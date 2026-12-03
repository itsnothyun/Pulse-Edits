"""Private montage worker. Main owns the work folder and validates every path.

Request (stdin JSON), one of:
  {"action": "analyze", "work": dir, "inputs": [abs paths], "sound": abs path}
  {"action": "plan", "work": dir, "target_ms": int, "aspect": "9:16", "seed": int,
   "punch": bool, "ramp": bool, "locks": [{"frame": start frame, "moment": id}]}
  {"action": "retime", "work": dir, "plan": {...}}
  {"action": "render", "work": dir, "plan": {...}, "output": abs path, "codec": "h264"|"hevc",
   "preview": bool, "source_mix": bool}
Output: JSON lines {"type": "progress", "phase", "percent"} then {"ok": true, "result": ...}
or {"ok": false, "error": code}. SIGTERM cancels (the running FFmpeg is killed).
"""
import json
import logging
import os
import signal
import subprocess
import sys

from bridge_runner import reserve_stdout_for_protocol, emit

logger = logging.getLogger('montage_runner')
ACTIONS = ('analyze', 'plan', 'retime', 'render')
VIDEO_EXT = ('.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi')
PHOTO_EXT = ('.jpg', '.jpeg', '.png', '.webp')
AUDIO_EXT = ('.m4a', '.mp3', '.wav', '.aac', '.flac', '.ogg', '.opus')
MAX_INPUTS = 24
ERROR_CODES = frozenset({'invalid', 'no_inputs', 'no_moments', 'no_audio', 'unreadable', 'render_failed',
                         'cancelled', 'engine_unavailable', 'failed'})


def is_file(path, extensions):
    return (isinstance(path, str) and os.path.isabs(path) and path.lower().endswith(extensions)
            and os.path.isfile(path) and '\0' not in path)


def validate(config):
    if not isinstance(config, dict) or config.get('action') not in ACTIONS:
        raise ValueError('action')
    work = config.get('work')
    if not isinstance(work, str) or not os.path.isabs(work) or not os.path.isdir(work):
        raise ValueError('work')
    action = config['action']
    if action == 'analyze':
        inputs = config.get('inputs')
        if not isinstance(inputs, list) or not 0 < len(inputs) <= MAX_INPUTS:
            raise ValueError('inputs')
        if not all(is_file(p, VIDEO_EXT + PHOTO_EXT) for p in inputs):
            raise ValueError('inputs')
        if not any(p.lower().endswith(VIDEO_EXT) for p in inputs) and len(inputs) < 2:
            raise ValueError('inputs')
        if not is_file(config.get('sound'), AUDIO_EXT):
            raise ValueError('sound')
    if action == 'render':
        output = config.get('output')
        if not isinstance(output, str) or not os.path.isabs(output) or not output.endswith('.mp4'):
            raise ValueError('output')
        if config.get('codec', 'h264') not in ('h264', 'hevc'):
            raise ValueError('codec')
    if action in ('plan',):
        if config.get('aspect', '9:16') not in ('9:16', '4:5', '1:1', '16:9'):
            raise ValueError('aspect')
        target = config.get('target_ms', 30000)
        if not isinstance(target, int) or not 0 <= target <= 600000:
            raise ValueError('target')
    return config


def read_json(path):
    with open(path, encoding='utf-8') as handle:
        return json.load(handle)


def write_json(path, data):
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf-8') as handle:
        json.dump(data, handle)
    os.replace(tmp, path)


def progress(phase, base=0.0, span=1.0):
    last = [-1]

    def report(fraction):
        percent = int(round((base + span * max(0.0, min(1.0, fraction))) * 100))
        if percent != last[0]:
            last[0] = percent
            emit({'type': 'progress', 'phase': phase, 'percent': percent})
    return report


def normalize_sound(sound, work, canceller):
    """The chosen sound as AAC in the work folder: one decodable copy for beats and the mix."""
    from clip_engine.services.media_process import media_child_env
    out = os.path.join(work, 'sound.m4a')
    stamp = os.path.join(work, 'sound.json')
    stat = os.stat(sound)
    key = {'path': os.path.realpath(sound), 'size': stat.st_size, 'mtime': int(stat.st_mtime)}
    if os.path.isfile(out) and os.path.isfile(stamp) and read_json(stamp) == key:
        return out
    command = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', sound, '-map', '0:a:0', '-vn', '-ac', '2',
               '-ar', '48000', '-c:a', 'aac', '-b:a', '256k', out]
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, env=media_child_env())
    canceller.child = process
    process.wait()
    canceller.child = None
    canceller.check()
    if process.returncode != 0:
        raise LookupError('no_audio')
    write_json(stamp, key)
    return out


def thumbs_for(work, analysis, ids):
    from clip_engine.services.montage_analysis import thumbnail
    folder = os.path.join(work, 'thumbs')
    os.makedirs(folder, exist_ok=True)
    moments = {m['id']: m for m in analysis['moments']}
    out = {}
    for moment_id in ids:
        m = moments.get(moment_id)
        if not m:
            continue
        path = os.path.join(folder, f'{moment_id}.jpg')
        if not os.path.isfile(path):
            source = analysis['sources'][m['source']]
            thumbnail(source.get('render_path') or source['path'], m['kind'], m['peak_ms'], path)
        if os.path.isfile(path):
            out[moment_id] = path
    return out


def plan_payload(work, analysis, plan):
    ids = [s['moment'] for s in plan['shots']] + list(plan.get('alternatives', []))
    thumbs = thumbs_for(work, analysis, ids)
    moments = {m['id']: m for m in analysis['moments']}
    return {
        'plan': plan,
        'moments': {i: {'id': i, 'source': moments[i]['source'], 'kind': moments[i]['kind'],
                        'peak_ms': moments[i]['peak_ms'], 'score': moments[i]['score'],
                        'signals': moments[i]['signals'], 'thumb': thumbs.get(i)} for i in ids if i in moments},
        'sources': [{'index': s['index'], 'path': s['path'], 'kind': s['kind'], 'duration_ms': s['duration_ms'],
                     'width': s['width'], 'height': s['height'], 'sampled': s.get('sampled', False)}
                    for s in analysis['sources']],
    }


def run(config, canceller):
    from clip_engine.services import montage_analysis as ma
    from clip_engine.services import montage_plan as mp
    from clip_engine.services.montage_render import render_montage
    work = config['work']
    action = config['action']
    if action == 'analyze':
        inputs = config['inputs']
        sound = normalize_sound(config['sound'], work, canceller)
        emit({'type': 'progress', 'phase': 'music', 'percent': 0})
        try:
            grid = ma.analyze_music(sound)
        except ValueError:
            raise LookupError('no_audio')
        write_json(os.path.join(work, 'music.json'), grid.to_dict())
        sources = []
        cache = config.get('cache') if isinstance(config.get('cache'), str) and os.path.isabs(config['cache']) else os.path.join(work, 'cache')
        for i, path in enumerate(inputs):
            report = progress('analyze', i / len(inputs), 1 / len(inputs))
            try:
                sources.append(ma.analyze_source(path, i, cache, canceller, report))
            except (ValueError, OSError):
                logger.warning('Input %s could not be analyzed', i)
                raise LookupError('unreadable')
        moments = mp.build_moments(sources)
        if not moments:
            raise LookupError('no_moments')
        slim = [{k: v for k, v in s.items() if k != 'frames'} for s in sources]
        analysis = {'sources': slim, 'moments': [m.to_dict() for m in moments]}
        write_json(os.path.join(work, 'analysis.json'), analysis)
        return {'sources': len(slim), 'moments': len(moments), 'bpm': grid.bpm,
                'sound_ms': grid.duration_ms, 'beats': len(grid.beats), 'drops': len(grid.drops)}
    analysis = read_json(os.path.join(work, 'analysis.json'))
    grid = mp.MusicGrid.from_dict(read_json(os.path.join(work, 'music.json')))
    if action == 'plan':
        target = mp.clamp_target(int(config.get('target_ms', 30000)), grid.duration_ms)
        slots = mp.plan_slots(grid, target, punch=bool(config.get('punch', True)), ramp=bool(config.get('ramp', False)))
        by_frame = {s.start_frame: s.index for s in slots}
        locks = {by_frame[int(lock['frame'])]: str(lock['moment']) for lock in (config.get('locks') or [])
                 if isinstance(lock, dict) and isinstance(lock.get('frame'), int) and lock['frame'] in by_frame}
        plan = mp.make_plan(analysis, grid, target, config.get('aspect', '9:16'), int(config.get('seed', 0)),
                            locks=locks, slots=slots)
        if not plan['shots']:
            raise LookupError('no_moments')
        write_json(os.path.join(work, 'plan.json'), plan)
        return plan_payload(work, analysis, plan)
    if action == 'retime':
        plan = mp.retime_shots(config['plan'], analysis)
        if not plan['shots']:
            raise LookupError('no_moments')
        write_json(os.path.join(work, 'plan.json'), plan)
        return plan_payload(work, analysis, plan)
    plan = mp.retime_shots(config['plan'], analysis)
    return render_montage(plan, analysis, os.path.join(work, 'sound.m4a'), config['output'], work,
                          codec=config.get('codec', 'h264'), preview=bool(config.get('preview')),
                          source_mix=bool(config.get('source_mix')), canceller=canceller,
                          progress=progress('preview' if config.get('preview') else 'export'))


def main():
    reserve_stdout_for_protocol()
    try:
        from clip_engine.logging_safety import install_safe_logging
        install_safe_logging()
        raw = sys.stdin.read(4 * 1024 * 1024 + 1)
        try:
            if len(raw) > 4 * 1024 * 1024:
                raise ValueError('size')
            config = validate(json.loads(raw))
        except ValueError:
            emit({'ok': False, 'error': 'invalid'})
            return 1
        os.environ['LOCAL_MODE'] = 'true'
        from network_guard import install
        install()
        from clip_engine.services.montage_analysis import Canceller, Cancelled
        from clip_engine.services.montage_render import RenderError
        canceller = Canceller()
        if os.name != 'nt':
            signal.signal(signal.SIGTERM, lambda *_: canceller.cancel())
        try:
            emit({'ok': True, 'result': run(config, canceller)})
            return 0
        except Cancelled:
            emit({'ok': False, 'error': 'cancelled'})
            return 1
        except RenderError:
            emit({'ok': False, 'error': 'cancelled' if canceller.flag.is_set() else 'render_failed'})
            return 1
        except LookupError as error:
            code = str(error.args[0]) if error.args else 'failed'
            emit({'ok': False, 'error': code if code in ERROR_CODES else 'failed'})
            return 1
    except ImportError:
        emit({'ok': False, 'error': 'engine_unavailable'})
        return 1
    except Exception as error:
        try:
            logger.error('Montage failed: %s', type(error).__name__)
        except Exception:
            pass
        emit({'ok': False, 'error': 'failed'})
        return 1


if __name__ == '__main__':
    sys.exit(main())
