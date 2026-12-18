"""Render a local Walzer composition into the selected Riff library.

Run this as a musician or agent in its own workspace. Like running a local
JavaScript program, only pass files you trust. No HTTP route evaluates source.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid
import wave

from paths import DATA, OUTPUTS
SOUNDS = ("keys", "pluck", "bass", "sine", "triangle", "saw", "square")


def render(store, source, levels, parent=None, *, notation=None):
    if not levels or any(not 0 <= level <= 1 for level in levels):
        raise ValueError("Supply one intensity in 0..1 per pass.")
    if parent:
        store.track(parent)

    # Render outside the import directory. The library's ordinary CLI importer
    # should never observe half a WAV or publish it without its composition.
    with tempfile.TemporaryDirectory(dir=store.outputs) as temp:
        score = Path(temp) / "score.music.js"
        raw = Path(temp) / "take.pcm"
        score.write_bytes((json.dumps(notation) if notation else source).encode("utf-8"))
        if not shutil.which("node") or not (Path(__file__).parent / "node_modules/walzerjs").is_dir():
            raise ValueError("Install Node.js 22.12 or newer and run npm ci in Riff to enable Walzer.")
        run = subprocess.run(["node", str(Path(__file__).with_name("walzer.mjs")), str(score),
                              str(raw), json.dumps(levels), "abc" if notation else "program"],
                             capture_output=True, text=True)
        if run.returncode:
            raise ValueError(run.stderr.strip() or "Walzer failed to render the score.")
        report = json.loads(run.stdout)
        if raw.stat().st_size != report["frames"] * 4:
            raise ValueError("Walzer returned an incomplete stereo recording.")

        song = Path(temp) / "take.wav"
        digest = hashlib.sha256()
        with wave.open(str(song), "wb") as wav, raw.open("rb") as samples:
            wav.setparams((2, 2, report["rate"], report["frames"], "NONE", "NONE"))
            while chunk := samples.read(65536):
                digest.update(chunk)
                wav.writeframesraw(chunk)

        track_id = uuid.uuid4().hex
        target = store.outputs / "walzer" / (track_id + ".wav")
        target.parent.mkdir(exist_ok=True)
        recipe = {"title": report.get("title") or "Walzer composition",
                  "style": "Walzer · " + ", ".join(report["tracks"]),
                  "mode": "instrumental", "lyrics": "", "seed": str(report["seed"]),
                  "walzer_source_sha256": hashlib.sha256(source.encode("utf-8")).hexdigest(),
                  "walzer_intensity": levels, "walzer": {**report, "source": source}}
        if notation:
            recipe.update(abc=source, cot="melody", walzer_sound=notation["sound"],
                          walzer_voices=notation["voices"])
            recipe["walzer"].update(format="abc", sound=notation["sound"], voices=notation["voices"])
        if parent:
            recipe["parent_track_id"] = parent
        metrics = {"renderer": "walzer", "pcm_sha256": digest.hexdigest()}
        song.rename(target)
        try:
            store.add_track(target, recipe, metrics, track_id=track_id)
        except Exception:
            target.unlink(missing_ok=True)
            raise
    return {"id": track_id, **report, **metrics}


def render_score(store, data):
    """Play the checked voices in a Riff score through Walzer."""
    if set(data) - {"abc", "title", "voices", "sound"}:
        raise ValueError("A score takes ABC notation, title, voices and sound.")
    source, title = data.get("abc"), data.get("title") or "Walzer take"
    sound, voices = data.get("sound", "keys"), data.get("voices")
    if not isinstance(source, str) or not source.strip() or not isinstance(title, str):
        raise ValueError("Choose a score and a title.")
    if sound not in SOUNDS:
        raise ValueError("Choose a Walzer synthesizer.")
    if voices is not None and (not isinstance(voices, list) or
                               not all(type(i) is int and i >= 0 for i in voices)):
        raise ValueError("Choose voices by their position in the score.")
    return render(store, source, [1], notation={"abc": source, "title": title,
                                               "sound": sound, "voices": voices})


def mix(store, data):
    """Keep both library recordings and save the arrangement as a new take."""
    if set(data) - {"base", "layer", "balance", "offset"}:
        raise ValueError("Choose two recordings, a balance and a start time.")
    base, layer = data.get("base"), data.get("layer")
    if not isinstance(base, str) or not isinstance(layer, str) or base == layer:
        raise ValueError("Choose two different recordings.")
    parent = store.track(base)
    part = store.track(layer)
    if not part["recipe"].get("walzer"):
        raise ValueError("Choose a Walzer part to layer over the recording.")
    balance, offset = data.get("balance", 0.35), data.get("offset", 0)
    if type(balance) not in (int, float) or not 0 < balance < 1:
        raise ValueError("Choose a balance between the two recordings.")
    if type(offset) not in (int, float) or not 0 <= offset < parent["audio"]["duration"]:
        raise ValueError("Start the part within the recording.")
    if not shutil.which("ffmpeg"):
        raise ValueError("Mixing recordings requires FFmpeg.")

    track_id = uuid.uuid4().hex
    destination = store.outputs / "walzer" / (track_id + ".wav")
    destination.parent.mkdir(exist_ok=True)
    # Resample before delaying, so the offset is exact to the nearest output sample.
    delay = round(offset * 48000)
    graph = ("[0:a]aresample=48000[base];"
             f"[1:a]aresample=48000,adelay={delay}S:all=1[part];"
             f"[base][part]amix=inputs=2:weights='{1 - balance} {balance}':normalize=0:duration=longest")
    with tempfile.TemporaryDirectory(dir=store.outputs) as temp:
        path = Path(temp) / "mix.wav"
        run = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
                              "-i", str(store.audio_path(base)), "-i", str(store.audio_path(layer)),
                              "-filter_complex", graph, "-ac", "2", "-c:a", "pcm_s16le", str(path)],
                             capture_output=True)
        if run.returncode:
            raise ValueError("Riff could not mix these recordings.")
        recipe = {key: parent["recipe"][key] for key in ("seed", "style", "lyrics", "mode")
                  if key in parent["recipe"]}
        recipe.update(title=f'{parent["title"]} + {part["title"]}', parent_track_id=base,
                      walzer_layer_id=layer, walzer_mix={"balance": balance, "offset": delay / 48000})
        path.rename(destination)
        try:
            store.add_track(destination, recipe, {"renderer": "mix"}, track_id=track_id)
        except Exception:
            destination.unlink(missing_ok=True)
            raise
    return {"id": track_id, "base": base, "layer": layer, **recipe["walzer_mix"]}


def main():
    from studio_core import Store

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("program", type=Path, help="Trusted local .music.js file")
    parser.add_argument("--intensity", nargs="+", type=float, default=[1.0],
                        help="One level from 0 to 1 per pass through the piece")
    parser.add_argument("--parent", help="The Riff take this variation develops")
    parser.add_argument("--over", help="Mix the new part over this library recording")
    parser.add_argument("--balance", type=float, help="Fraction of Walzer in the mix (default 0.35)")
    parser.add_argument("--offset", type=float, help="Part start in seconds (default 0)")
    args = parser.parse_args()
    if not args.over and (args.balance is not None or args.offset is not None):
        parser.error("--balance and --offset require --over")
    try:
        store = Store(DATA, OUTPUTS)
        if args.over:
            store.track(args.over)
        result = render(store, args.program.read_bytes().decode("utf-8"), args.intensity, args.parent)
        if args.over:
            options = {key: value for key, value in vars(args).items()
                       if key in ("balance", "offset") and value is not None}
            result = {"part": result, "mix": mix(store, {"base": args.over, "layer": result["id"], **options})}
    except (ValueError, OSError, KeyError) as error:
        parser.error(str(error))
    print(json.dumps(result))


if __name__ == "__main__":
    main()
