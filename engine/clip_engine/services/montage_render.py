"""Montage render: frame-exact shots on the beat grid, music bed, one encode.

Each shot is rendered on its own to an intermediate with exactly its frame
count (so every cut lands on the frame nearest its beat), then the shots are
concatenated and encoded once to H.264 or HEVC with the music mixed in.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
from typing import Any, Callable, Optional

from clip_engine.services.media_process import media_child_env
from clip_engine.services.montage_analysis import Canceller, NO_CANCEL

logger = logging.getLogger(__name__)

AUDIO_RATE = 48000
SOURCE_MIX_DB = -18.0
MUSIC_FADE_IN_S = 0.04
MUSIC_FADE_OUT_S = 0.8
EDGE_FADE_S = 0.012   # per-shot source audio fades, so cuts never click


COLOR_TAGS = ["-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]


class RenderError(Exception):
    pass


def _run(command: list[str], canceller: Canceller, timeout: float = 1800) -> None:
    canceller.check()
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, env=media_child_env())
    canceller.child = process
    try:
        _, err = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        raise RenderError("timeout")
    finally:
        canceller.child = None
    canceller.check()
    if process.returncode != 0:
        tail = (err or b"").decode("utf-8", "replace").strip().splitlines()[-3:]
        logger.error("ffmpeg failed: %s", " | ".join(line[-200:] for line in tail))
        raise RenderError("ffmpeg")


_ENCODERS: Optional[str] = None


def _has_encoder(name: str) -> bool:
    global _ENCODERS
    if _ENCODERS is None:
        try:
            out = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=20, env=media_child_env())
            _ENCODERS = out.stdout
        except (OSError, subprocess.SubprocessError):
            _ENCODERS = ""
    return f" {name} " in _ENCODERS


def h264_args(mbps: float, crf: int, preset: str) -> list[str]:
    """Same policy as the clip renderer: the app's LGPL FFmpeg has VideoToolbox on
    macOS and OpenH264 elsewhere; x264 only where a developer FFmpeg has it."""
    if sys.platform == "darwin" and _has_encoder("h264_videotoolbox"):
        return ["-c:v", "h264_videotoolbox", "-allow_sw", "1", "-profile:v", "high", "-b:v", f"{mbps:g}M"]
    if _has_encoder("libx264"):
        return ["-c:v", "libx264", "-preset", preset, "-crf", str(crf)]
    if _has_encoder("libopenh264"):
        return ["-c:v", "libopenh264", "-b:v", f"{mbps:g}M"]
    raise RenderError("no_encoder")


def hevc_args(mbps: float) -> Optional[list[str]]:
    if sys.platform == "darwin" and _has_encoder("hevc_videotoolbox"):
        return ["-c:v", "hevc_videotoolbox", "-allow_sw", "1", "-b:v", f"{mbps:g}M", "-tag:v", "hvc1"]
    if _has_encoder("libx265"):
        return ["-c:v", "libx265", "-preset", "fast", "-crf", "21", "-tag:v", "hvc1"]
    return None


def zoom_expression(shot: dict[str, Any], fps: int) -> Optional[str]:
    """Per-frame scale factor: a punch on the hit, or a slow push on stills."""
    seconds = shot["end_frame"] - shot["start_frame"]
    seconds = max(1, seconds) / fps
    if shot.get("punch"):
        # Snap in 14 % on the hit, settle to 4 % over ~0.3 s.
        return "(1.04+0.10*exp(-t/0.11))"
    if shot.get("kind") == "photo":
        return f"(1+0.09*t/{seconds:.3f})"
    return None


def video_filter(shot: dict[str, Any], size: tuple[int, int], fps: int, src_fps_hint: float = 30.0) -> str:
    out_w, out_h = size
    x, y, w, h = shot["crop"]
    parts = []
    if shot.get("ramp_at_ms") is not None:
        # 1x up to the hit, then half speed: stretch timestamps after the ramp point.
        at = shot["ramp_at_ms"] / 1000
        parts.append(f"setpts='if(lt(T,{at:.4f}),PTS-STARTPTS,PTS-STARTPTS+(PTS-STARTPTS-{at:.4f}/TB))'")
    else:
        parts.append("setpts=PTS-STARTPTS")
    parts.append(f"fps={fps}")
    parts.append(f"crop={w}:{h}:{x}:{y}")
    parts.append(f"scale={out_w}:{out_h}:flags=lanczos:out_color_matrix=bt709:out_range=tv")
    zoom = zoom_expression(shot, fps)
    if zoom:
        parts.append(f"scale=w='trunc({out_w}*{zoom}/2)*2':h='trunc({out_h}*{zoom}/2)*2':eval=frame:flags=bicubic")
        parts.append(f"crop={out_w}:{out_h}:(in_w-{out_w})/2:(in_h-{out_h})/2")
    parts.append("setsar=1")
    parts.append("format=yuv420p")
    return ",".join(parts)


def render_shot(shot: dict[str, Any], source: dict[str, Any], out_path: str, size: tuple[int, int], fps: int,
                preview: bool, canceller: Canceller) -> None:
    frames = int(shot["end_frame"] - shot["start_frame"])
    if frames <= 0:
        raise RenderError("empty_shot")
    seconds = frames / fps
    if shot.get("kind") == "photo":
        inputs = ["-loop", "1", "-framerate", str(fps), "-t", f"{seconds + 0.5:.3f}", "-i", source["render_path"]]
    else:
        start = shot["src_start_ms"] / 1000
        need = shot["src_ms"] / 1000 + 0.5
        inputs = ["-ss", f"{start:.3f}", "-t", f"{need:.3f}", "-i", source["path"]]
    # Intermediates: high bitrate, re-encoded once in the final pass.
    encode = h264_args(6 if preview else 40, 26 if preview else 12, "ultrafast" if preview else "veryfast")
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *inputs,
               "-filter_complex", f"[0:v]{video_filter(shot, size, fps)}[v]", "-map", "[v]",
               "-frames:v", str(frames), "-an", *encode, "-bf", "0", "-g", str(fps), *COLOR_TAGS,
               "-r", str(fps), "-video_track_timescale", str(fps * 512), out_path]
    _run(command, canceller)


def render_shot_audio(shot: dict[str, Any], source: dict[str, Any], out_path: str, fps: int, canceller: Canceller) -> None:
    """The shot's own sound at the shot's exact length (silence for stills and slow-mo)."""
    frames = int(shot["end_frame"] - shot["start_frame"])
    samples = frames * AUDIO_RATE // fps
    seconds = frames / fps
    if shot.get("kind") == "photo" or not source.get("has_audio"):
        command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                   f"anullsrc=r={AUDIO_RATE}:cl=stereo", "-af", f"atrim=end_sample={samples}", "-c:a", "pcm_s16le", out_path]
        _run(command, canceller)
        return
    real = (shot["ramp_at_ms"] / 1000) if shot.get("ramp_at_ms") is not None else seconds
    fade_out = max(0.0, real - EDGE_FADE_S)
    chain = (f"[0:a]aresample={AUDIO_RATE},aformat=channel_layouts=stereo,atrim=0:{real:.4f},asetpts=PTS-STARTPTS,"
             f"afade=t=in:d={EDGE_FADE_S},afade=t=out:st={fade_out:.4f}:d={EDGE_FADE_S},apad,atrim=end_sample={samples}[a]")
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-ss", f"{shot['src_start_ms'] / 1000:.3f}",
               "-t", f"{seconds + 0.5:.3f}", "-i", source["path"], "-filter_complex", chain, "-map", "[a]",
               "-c:a", "pcm_s16le", out_path]
    _run(command, canceller)


def final_encoder(codec: str, preview: bool, size: tuple[int, int]) -> tuple[list[str], str]:
    """Encoder arguments and the codec actually used (HEVC falls back to H.264 without an encoder)."""
    pixels = size[0] * size[1] / (1080 * 1920)
    gop = ["-g", "60", "-pix_fmt", "yuv420p"]
    if preview:
        return h264_args(4, 27, "veryfast") + gop, "h264"
    if codec == "hevc":
        args = hevc_args(round(9 * max(0.6, pixels), 1))
        if args:
            return args + gop, "hevc"
    return h264_args(round(14 * max(0.6, pixels), 1), 18, "medium") + gop, "h264"


def render_montage(
    plan: dict[str, Any],
    analysis: dict[str, Any],
    music_path: str,
    out_path: str,
    work_dir: str,
    codec: str = "h264",
    preview: bool = False,
    source_mix: bool = False,
    source_mix_db: float = SOURCE_MIX_DB,
    canceller: Canceller = NO_CANCEL,
    progress: Optional[Callable[[float], None]] = None,
) -> dict[str, Any]:
    fps = int(plan.get("fps", 30))
    width, height = plan["size"]
    if preview:
        width, height = width // 2 // 2 * 2, height // 2 // 2 * 2
    size = (width, height)
    sources = analysis["sources"]
    shots = plan["shots"]
    if not shots:
        raise RenderError("no_shots")
    total_frames = int(shots[-1]["end_frame"])
    seconds = total_frames / fps
    temp = os.path.join(work_dir, "render-tmp")
    shutil.rmtree(temp, ignore_errors=True)
    os.makedirs(temp)
    try:
        listing = []
        audio_listing = []
        steps = len(shots) * (2 if source_mix else 1) + 2
        done = 0
        for i, shot in enumerate(shots):
            source = sources[shot["source"]]
            shot_path = os.path.join(temp, f"shot{i:03d}.mp4")
            render_shot(shot, source, shot_path, size, fps, preview, canceller)
            # Exact durations: a still's file can lack its last frame's duration,
            # which would start the next shot one frame early.
            listing.append(f"file '{shot_path}'\nduration {(shot['end_frame'] - shot['start_frame']) / fps:.6f}")
            done += 1
            if progress:
                progress(done / steps)
            if source_mix:
                audio_path = os.path.join(temp, f"shot{i:03d}.wav")
                render_shot_audio(shot, source, audio_path, fps, canceller)
                audio_listing.append(f"file '{audio_path}'")
                done += 1
                if progress:
                    progress(done / steps)
        concat = os.path.join(temp, "shots.txt")
        with open(concat, "w", encoding="utf-8") as handle:
            handle.write("\n".join(listing) + "\n")
        inputs = ["-f", "concat", "-safe", "0", "-i", concat, "-i", music_path]
        fade_out = max(0.0, seconds - MUSIC_FADE_OUT_S)
        # Shots are already exact CFR: stamp frames by index. An fps filter here
        # re-snaps concat timestamps and can drop/duplicate a frame at a cut.
        graph = [f"[0:v]setpts=N/({fps}*TB),setsar=1,format=yuv420p[v]",
                 # No asetpts here: on an AAC input that starts at a negative PTS (encoder
                 # priming) it deadlocks FFmpeg 8's scheduler once video hits -frames:v.
                 f"[1:a]aresample={AUDIO_RATE},aformat=channel_layouts=stereo,atrim=0:{seconds:.4f},"
                 f"afade=t=in:d={MUSIC_FADE_IN_S},afade=t=out:st={fade_out:.4f}:d={MUSIC_FADE_OUT_S},apad,"
                 f"atrim=end_sample={total_frames * AUDIO_RATE // fps}[m]"]
        if source_mix:
            audio_concat = os.path.join(temp, "audio.txt")
            with open(audio_concat, "w", encoding="utf-8") as handle:
                handle.write("\n".join(audio_listing) + "\n")
            inputs += ["-f", "concat", "-safe", "0", "-i", audio_concat]
            graph.append(f"[2:a]volume={source_mix_db}dB[s]")
            graph.append("[m][s]amix=inputs=2:normalize=0:duration=first[a]")
            audio_label = "[a]"
        else:
            audio_label = "[m]"
        encoder, used_codec = final_encoder(codec, preview, size)
        partial = f"{out_path}.partial.mp4"
        command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *inputs,
                   "-filter_complex", ";".join(graph), "-map", "[v]", "-map", audio_label,
                   *encoder, *COLOR_TAGS, "-fps_mode", "passthrough", "-frames:v", str(total_frames),
                   "-c:a", "aac", "-b:a", "192k", "-ar", str(AUDIO_RATE), "-movflags", "+faststart",
                   "-video_track_timescale", str(fps * 512), partial]
        # A stalled encoder must not hold the worker for half an hour.
        _run(command, canceller, timeout=max(180.0, seconds * 12))
        os.replace(partial, out_path)
        if progress:
            progress(1.0)
        return {"path": out_path, "frames": total_frames, "duration_ms": int(round(seconds * 1000)),
                "width": width, "height": height, "codec": used_codec}
    finally:
        shutil.rmtree(temp, ignore_errors=True)
        try:
            os.remove(f"{out_path}.partial.mp4")
        except OSError:
            pass
