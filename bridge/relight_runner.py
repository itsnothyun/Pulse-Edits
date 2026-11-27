#!/usr/bin/env python3
"""Local opt-in IC-Light relighting worker for Pulse Edits Stills.

Reads one JSON request object from stdin and emits strictly one JSON line on
stdout (all logging/warnings are routed to stderr via reserve_stdout_for_protocol).
Zero network calls occur during inference: all HuggingFace/diffusers loaders
run strictly with local_files_only=True and offline env flags set.

Actions:
  {"action": "probe", "modelsDir"?: <abs dir>, "manifestFiles"?: [...]}
    -> {"ok": true, "device": "mps"|"cuda"|"cpu", "installed": bool, "missingFiles": [...], "missingDeps": [...]}

  {"action": "relight", "modelsDir": <abs dir>, "imagePath"|"imageBase64": ...,
   "prompt": ..., "negativePrompt"?: ..., "preset"?: ..., "maskPath"?: ...,
   "maskBase64"?: ..., "seed"?: int, "steps"?: int, "width"?: int, "height"?: int}
    -> {"ok": true, "imageBase64": ..., "width": int, "height": int, "device": ..., "elapsedMs": int}
    -> {"ok": false, "error": "MODEL_NOT_INSTALLED"|"DEPENDENCY_MISSING"|"INVALID_INPUT"|"INFERENCE_FAILED"|"OOM"}
"""

import base64
import hashlib
import importlib
import io
import json
import logging
import os
import sys
import time

# Force strict offline mode before any huggingface/transformers/diffusers import.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["DIFFUSERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

# Ensure sibling bridge modules are importable even when launched from userData venv.
_BRIDGE_DIR = os.path.dirname(os.path.abspath(__file__))
if _BRIDGE_DIR not in sys.path:
    sys.path.insert(0, _BRIDGE_DIR)

from bridge_runner import emit, reserve_stdout_for_protocol  # noqa: E402

logger = logging.getLogger("relight_runner")

ACTIONS = ("probe", "relight")
ERROR_CODES = frozenset({
    "MODEL_NOT_INSTALLED",
    "DEPENDENCY_MISSING",
    "INVALID_INPUT",
    "INFERENCE_FAILED",
    "OOM",
})

REQUIRED_DEPENDENCIES = ("torch", "diffusers", "transformers", "safetensors", "PIL")

# Default relative layout inside modelsDir when manifestFiles is not explicitly passed.
DEFAULT_REQUIRED_FILES = (
    "iclight_sd15_fc.safetensors",
    "sd15/model_index.json",
    "sd15/scheduler/scheduler_config.json",
    "sd15/text_encoder/config.json",
    "sd15/text_encoder/model.fp16.safetensors",
    "sd15/tokenizer/merges.txt",
    "sd15/tokenizer/special_tokens_map.json",
    "sd15/tokenizer/tokenizer_config.json",
    "sd15/tokenizer/vocab.json",
    "sd15/unet/config.json",
    "sd15/unet/diffusion_pytorch_model.fp16.safetensors",
    "sd15/vae/config.json",
    "sd15/vae/diffusion_pytorch_model.fp16.safetensors",
)

MAX_STDIN_BYTES = 24 * 1024 * 1024
MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_PROMPT_LEN = 1000
DEFAULT_NEGATIVE_PROMPT = (
    "lowres, bad anatomy, bad hands, cropped, worst quality, low quality, "
    "cartoon, anime, illustration, painting, blurry, artifacts"
)


class RelightError(RuntimeError):
    """Structured error carrying one of the fixed ERROR_CODES."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.relight_code = code if code in ERROR_CODES else "INFERENCE_FAILED"


def failure_code(error: BaseException) -> str:
    code = getattr(error, "relight_code", None)
    if code in ERROR_CODES:
        return code
    if isinstance(error, (ImportError, ModuleNotFoundError)):
        return "DEPENDENCY_MISSING"
    if isinstance(error, ValueError):
        return "INVALID_INPUT"
    msg = str(error).lower()
    if "out of memory" in msg or "mps backend out of memory" in msg or isinstance(error, MemoryError):
        return "OOM"
    return "INFERENCE_FAILED"


def _install_logging() -> None:
    try:
        from clip_engine.logging_safety import install_safe_logging
        install_safe_logging()
    except Exception:
        logging.basicConfig(
            level=logging.WARNING,
            format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
            stream=sys.stderr,
        )


def check_dependencies():
    """Return (available_bool, missing_dep_names)."""
    missing = []
    for mod_name in REQUIRED_DEPENDENCIES:
        try:
            importlib.import_module(mod_name)
        except Exception:
            missing.append(mod_name)
    return len(missing) == 0, missing


def detect_device() -> str:
    """Detect best available torch device: mps -> cuda -> cpu."""
    try:
        import torch
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _safe_join_under(base_dir: str, rel_path: str) -> str:
    if not isinstance(rel_path, str) or not rel_path or os.path.isabs(rel_path):
        raise RelightError("INVALID_INPUT", "Invalid manifest file path")
    norm = os.path.normpath(rel_path)
    if norm.startswith("..") or os.sep + ".." in norm:
        raise RelightError("INVALID_INPUT", "Manifest path escapes modelsDir")
    base_real = os.path.realpath(base_dir)
    target = os.path.realpath(os.path.join(base_real, norm))
    if target != base_real and not target.startswith(base_real + os.sep):
        raise RelightError("INVALID_INPUT", "Manifest path escapes modelsDir")
    return target


def check_manifest_files(models_dir, manifest_files=None, verify_hashes=False):
    """Verify required weight files exist (and optionally match expected size/sha256).

    Returns list of missing or mismatched relative file paths.
    """
    entries = manifest_files if isinstance(manifest_files, list) and manifest_files else [
        {"path": rel} for rel in DEFAULT_REQUIRED_FILES
    ]
    if not isinstance(models_dir, str) or not models_dir or not os.path.isdir(models_dir):
        return [
            e["path"] if isinstance(e, dict) and isinstance(e.get("path"), str) else str(e)
            for e in entries
        ]

    missing = []
    for entry in entries:
        if isinstance(entry, str):
            rel, expected_size, expected_sha = entry, None, None
        elif isinstance(entry, dict) and isinstance(entry.get("path"), str):
            rel = entry["path"]
            expected_size = entry.get("sizeBytes") if isinstance(entry.get("sizeBytes"), int) else None
            expected_sha = entry.get("sha256") if isinstance(entry.get("sha256"), str) else None
        else:
            continue

        try:
            full_path = _safe_join_under(models_dir, rel)
        except RelightError:
            missing.append(rel)
            continue

        if not os.path.isfile(full_path) or os.path.islink(full_path):
            missing.append(rel)
            continue

        if expected_size is not None:
            try:
                if os.path.getsize(full_path) != expected_size:
                    missing.append(rel)
                    continue
            except OSError:
                missing.append(rel)
                continue

        if verify_hashes and expected_sha:
            try:
                if _sha256_file(full_path).lower() != expected_sha.lower():
                    missing.append(rel)
                    continue
            except OSError:
                missing.append(rel)
                continue

    return missing


def compute_inference_size(orig_w: int, orig_h: int, target_w=None, target_h=None, device: str = "cpu"):
    """Compute SD 1.5 compatible (width, height) as multiples of 64 within [256, 768].

    light-transfer.ts extracts only low-frequency light and keeps full-resolution
    HF detail from the original photo, so 512-640px long side gives clean light
    with fast MPS/CPU turnaround.
    """
    if orig_w < 16 or orig_h < 16:
        raise RelightError("INVALID_INPUT", "Image dimensions too small")

    def snap64(val: float) -> int:
        return max(256, min(768, int(round(val / 64.0)) * 64))

    if isinstance(target_w, int) and isinstance(target_h, int) and target_w >= 256 and target_h >= 256:
        return snap64(target_w), snap64(target_h)

    default_long_side = 640 if device in ("mps", "cuda") else 512
    long_side = max(orig_w, orig_h)
    scale = default_long_side / float(long_side)
    return snap64(orig_w * scale), snap64(orig_h * scale)


def _read_safe_file(path: str, max_bytes: int) -> bytes:
    if not isinstance(path, str) or not os.path.isabs(path):
        raise RelightError("INVALID_INPUT", "Expected an absolute file path")
    if not os.path.isfile(path) or os.path.islink(path):
        raise RelightError("INVALID_INPUT", "Input file missing or invalid")
    size = os.path.getsize(path)
    if size <= 0 or size > max_bytes:
        raise RelightError("INVALID_INPUT", "Input file size out of bounds")
    with open(path, "rb") as handle:
        return handle.read()


def _decode_base64_image(raw_b64: str, max_bytes: int) -> bytes:
    if not isinstance(raw_b64, str) or not raw_b64:
        raise RelightError("INVALID_INPUT", "Empty base64 image")
    if raw_b64.startswith("data:"):
        parts = raw_b64.split(",", 1)
        if len(parts) != 2:
            raise RelightError("INVALID_INPUT", "Malformed data URL")
        raw_b64 = parts[1]
    if len(raw_b64) > (max_bytes * 4) // 3 + 16:
        raise RelightError("INVALID_INPUT", "Encoded image exceeds size limit")
    try:
        data = base64.b64decode(raw_b64, validate=True)
    except Exception as exc:
        raise RelightError("INVALID_INPUT", "Invalid base64 image") from exc
    if not data or len(data) > max_bytes:
        raise RelightError("INVALID_INPUT", "Decoded image size out of bounds")
    return data


def composite_foreground_image(image, mask_image=None, target_size=(512, 512)):
    """Resize RGB image to target_size and composite onto neutral gray (127) if a subject matte is provided."""
    from PIL import Image

    resample = getattr(Image, "Resampling", Image).LANCZOS
    rgb = image.convert("RGB").resize(target_size, resample)
    if mask_image is None:
        return rgb

    matte = mask_image.convert("L").resize(target_size, resample)
    neutral_bg = Image.new("RGB", target_size, (127, 127, 127))
    return Image.composite(rgb, neutral_bg, matte)


def run_ic_light_inference(
    models_dir: str,
    image_bytes: bytes,
    prompt: str,
    negative_prompt: str,
    mask_bytes=None,
    seed: int = 42,
    steps: int = 20,
    width=None,
    height=None,
):
    """Run foreground-conditioned IC-Light (iclight_sd15_fc) strictly from local weights."""
    import numpy as np
    from PIL import Image
    import safetensors.torch as sf
    import torch
    from diffusers import AutoencoderKL, DPMSolverMultistepScheduler, StableDiffusionPipeline, UNet2DConditionModel
    from transformers import CLIPTextModel, CLIPTokenizer

    t0 = time.monotonic()
    device = detect_device()
    dtype = torch.float16 if device in ("mps", "cuda") else torch.float32
    vae_dtype = torch.float32 if device == "mps" else dtype

    try:
        src_img = Image.open(io.BytesIO(image_bytes))
        src_img.load()
    except Exception as exc:
        raise RelightError("INVALID_INPUT", "Unreadable source image") from exc

    mask_img = None
    if mask_bytes is not None:
        try:
            mask_img = Image.open(io.BytesIO(mask_bytes))
            mask_img.load()
        except Exception:
            mask_img = None

    infer_w, infer_h = compute_inference_size(src_img.width, src_img.height, width, height, device=device)
    fg_img = composite_foreground_image(src_img, mask_img, target_size=(infer_w, infer_h))

    sd15_dir = os.path.join(models_dir, "sd15")
    iclight_path = os.path.join(models_dir, "iclight_sd15_fc.safetensors")

    tokenizer = CLIPTokenizer.from_pretrained(sd15_dir, subfolder="tokenizer", local_files_only=True)
    text_encoder = CLIPTextModel.from_pretrained(
        sd15_dir, subfolder="text_encoder", variant="fp16", torch_dtype=dtype, local_files_only=True
    )
    vae = AutoencoderKL.from_pretrained(
        sd15_dir, subfolder="vae", variant="fp16", torch_dtype=vae_dtype, local_files_only=True
    )
    unet = UNet2DConditionModel.from_pretrained(
        sd15_dir, subfolder="unet", variant="fp16", torch_dtype=dtype, local_files_only=True
    )
    scheduler = DPMSolverMultistepScheduler.from_pretrained(
        sd15_dir, subfolder="scheduler", local_files_only=True
    )
    scheduler.config.use_karras_sigmas = True

    # Expand UNet conv_in from 4 to 8 channels for foreground latent conditioning (lllyasviel/ic-light).
    with torch.no_grad():
        new_conv_in = torch.nn.Conv2d(
            8,
            unet.conv_in.out_channels,
            unet.conv_in.kernel_size,
            unet.conv_in.stride,
            unet.conv_in.padding,
        )
        new_conv_in.weight.zero_()
        new_conv_in.weight[:, :4, :, :].copy_(unet.conv_in.weight)
        new_conv_in.bias = unet.conv_in.bias
        unet.conv_in = new_conv_in

    unet_original_forward = unet.forward

    def hooked_unet_forward(sample, timestep, encoder_hidden_states, **kwargs):
        cross_kwargs = kwargs.get("cross_attention_kwargs") or {}
        c_concat = cross_kwargs["concat_conds"].to(sample)
        c_concat = torch.cat([c_concat] * (sample.shape[0] // c_concat.shape[0]), dim=0)
        new_sample = torch.cat([sample, c_concat], dim=1)
        kwargs["cross_attention_kwargs"] = {}
        return unet_original_forward(new_sample, timestep, encoder_hidden_states, **kwargs)

    unet.forward = hooked_unet_forward

    # Merge additive IC-Light offset weights onto the base SD 1.5 UNet.
    sd_offset = sf.load_file(iclight_path)
    sd_origin = unet.state_dict()
    sd_merged = {
        key: sd_origin[key] + sd_offset[key].to(sd_origin[key].device, dtype=sd_origin[key].dtype)
        for key in sd_origin.keys()
    }
    unet.load_state_dict(sd_merged, strict=True)
    del sd_offset, sd_origin, sd_merged

    text_encoder = text_encoder.to(device=device, dtype=dtype)
    vae = vae.to(device=device, dtype=vae_dtype)
    unet = unet.to(device=device, dtype=dtype)

    pipe = StableDiffusionPipeline(
        vae=vae,
        text_encoder=text_encoder,
        tokenizer=tokenizer,
        unet=unet,
        scheduler=scheduler,
        safety_checker=None,
        feature_extractor=None,
        requires_safety_checker=False,
    )
    pipe.set_progress_bar_config(disable=True)

    # Encode foreground image into latent space for 8-channel conditioning.
    fg_arr = np.asarray(fg_img, dtype=np.float32) / 127.5 - 1.0
    fg_tensor = torch.from_numpy(fg_arr).permute(2, 0, 1).unsqueeze(0).to(device=device, dtype=vae_dtype)

    generator = torch.Generator(device="cpu").manual_seed(int(seed))

    with torch.inference_mode():
        concat_conds = vae.encode(fg_tensor).latent_dist.mode() * vae.config.scaling_factor
        concat_conds = concat_conds.to(device=device, dtype=dtype)
        result = pipe(
            prompt=prompt,
            negative_prompt=negative_prompt,
            width=infer_w,
            height=infer_h,
            num_inference_steps=steps,
            guidance_scale=2.0,
            generator=generator,
            cross_attention_kwargs={"concat_conds": concat_conds},
        )
        out_img = result.images[0]

    buf = io.BytesIO()
    out_img.save(buf, format="PNG")
    elapsed_ms = int(round((time.monotonic() - t0) * 1000))
    return {
        "ok": True,
        "imageBase64": base64.b64encode(buf.getvalue()).decode("ascii"),
        "width": out_img.width,
        "height": out_img.height,
        "device": device,
        "elapsedMs": elapsed_ms,
    }


def validate_relight_request(config: dict) -> dict:
    models_dir = config.get("modelsDir")
    if not isinstance(models_dir, str) or not os.path.isabs(models_dir):
        raise RelightError("INVALID_INPUT", "modelsDir must be an absolute path")

    prompt = config.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_LEN:
        raise RelightError("INVALID_INPUT", "Invalid prompt")

    negative_prompt = config.get("negativePrompt", DEFAULT_NEGATIVE_PROMPT)
    if not isinstance(negative_prompt, str) or len(negative_prompt) > MAX_PROMPT_LEN:
        raise RelightError("INVALID_INPUT", "Invalid negativePrompt")

    image_path = config.get("imagePath")
    image_b64 = config.get("imageBase64")
    if image_path is not None:
        image_bytes = _read_safe_file(image_path, MAX_IMAGE_BYTES)
    elif image_b64 is not None:
        image_bytes = _decode_base64_image(image_b64, MAX_IMAGE_BYTES)
    else:
        raise RelightError("INVALID_INPUT", "Either imagePath or imageBase64 is required")

    mask_bytes = None
    if config.get("maskPath") is not None:
        mask_bytes = _read_safe_file(config["maskPath"], MAX_IMAGE_BYTES)
    elif config.get("maskBase64") is not None:
        mask_bytes = _decode_base64_image(config["maskBase64"], MAX_IMAGE_BYTES)

    seed = config.get("seed", 42)
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise RelightError("INVALID_INPUT", "Invalid seed")

    steps = config.get("steps", 20)
    if not isinstance(steps, int) or isinstance(steps, bool) or steps < 4 or steps > 50:
        raise RelightError("INVALID_INPUT", "steps must be an integer between 4 and 50")

    width = config.get("width")
    height = config.get("height")
    if width is not None and (not isinstance(width, int) or isinstance(width, bool) or width < 64 or width > 2048):
        raise RelightError("INVALID_INPUT", "Invalid width")
    if height is not None and (not isinstance(height, int) or isinstance(height, bool) or height < 64 or height > 2048):
        raise RelightError("INVALID_INPUT", "Invalid height")

    manifest_files = config.get("manifestFiles") if isinstance(config.get("manifestFiles"), list) else None

    return {
        "models_dir": models_dir,
        "image_bytes": image_bytes,
        "mask_bytes": mask_bytes,
        "prompt": prompt.strip(),
        "negative_prompt": negative_prompt.strip(),
        "seed": seed,
        "steps": steps,
        "width": width,
        "height": height,
        "manifest_files": manifest_files,
    }


def handle_probe(config: dict) -> dict:
    models_dir = config.get("modelsDir")
    manifest_files = config.get("manifestFiles")
    verify_hashes = bool(config.get("verifyHashes", False))
    deps_ok, missing_deps = check_dependencies()
    device = detect_device()
    missing_files = check_manifest_files(models_dir, manifest_files, verify_hashes=verify_hashes) if models_dir else []
    installed = bool(deps_ok and bool(models_dir) and len(missing_files) == 0)
    return {
        "ok": True,
        "device": device,
        "installed": installed,
        "missingFiles": missing_files,
        "missingDeps": missing_deps,
    }


def handle_relight(config: dict) -> dict:
    req = validate_relight_request(config)
    deps_ok, _ = check_dependencies()
    if not deps_ok:
        raise RelightError("DEPENDENCY_MISSING", "Required Python ML packages are not installed")

    missing = check_manifest_files(req["models_dir"], req["manifest_files"], verify_hashes=False)
    if missing:
        raise RelightError("MODEL_NOT_INSTALLED", "Pinned IC-Light weights are missing or incomplete")

    return run_ic_light_inference(
        models_dir=req["models_dir"],
        image_bytes=req["image_bytes"],
        prompt=req["prompt"],
        negative_prompt=req["negative_prompt"],
        mask_bytes=req["mask_bytes"],
        seed=req["seed"],
        steps=req["steps"],
        width=req["width"],
        height=req["height"],
    )


def handle_request(config) -> dict:
    if not isinstance(config, dict):
        raise RelightError("INVALID_INPUT", "Request must be a JSON object")
    action = config.get("action")
    if action not in ACTIONS:
        raise RelightError("INVALID_INPUT", "Unsupported action")
    if action == "probe":
        return handle_probe(config)
    return handle_relight(config)


def main() -> int:
    reserve_stdout_for_protocol()
    try:
        _install_logging()
        raw = sys.stdin.read(MAX_STDIN_BYTES + 1)
        if not raw or len(raw) > MAX_STDIN_BYTES:
            raise RelightError("INVALID_INPUT", "Request missing or too large")
        try:
            payload = json.loads(raw)
        except Exception as exc:
            raise RelightError("INVALID_INPUT", "Malformed JSON request") from exc
        response = handle_request(payload)
        emit(response)
        return 0
    except Exception as error:
        code = failure_code(error)
        try:
            logger.error("Local relight failed (%s): %s", code, type(error).__name__)
        except Exception:
            pass
        emit({"ok": False, "error": code})
        return 1


if __name__ == "__main__":
    sys.exit(main())
