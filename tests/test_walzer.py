from array import array
import shutil
import wave
import tempfile
import unittest
from pathlib import Path

from capabilities import describe
from studio_core import Store
from test_operations import OperationFixture, conforms
from walzer_take import mix, render, render_score


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(shutil.which("node") and (ROOT / "node_modules/walzerjs").exists(),
                     "Install the optional composition engine with npm ci")
class WalzerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        home = Path(directory.name)
        self.store = Store(home / "data", home / "outputs")
        self.source = (ROOT / "examples/river.music.js").read_text()

    def test_edit_replay_and_compare(self):
        store = self.store
        first = render(store, self.source, [0.2, 0.9])
        track = store.track(first["id"])
        self.assertEqual(track["audio"]["sample_rate"], 48000)
        self.assertEqual(track["audio"]["channels"], 2)
        self.assertGreater(max(track["audio"]["waveform"]), 0.1)
        program = track["recipe"]["walzer"]
        again = render(store, program["source"], program["levels"])
        self.assertEqual(first["pcm_sha256"], again["pcm_sha256"])
        self.assertNotEqual(first["id"], again["id"])
        revised = render(store, self.source.replace("a4 e5", "c5 f5"), program["levels"], first["id"])
        self.assertNotEqual(first["pcm_sha256"], revised["pcm_sha256"])
        lineage = store.lineage(revised["id"])
        self.assertEqual(len(lineage["nodes"]), 2)
        self.assertEqual([c["field"] for c in lineage["edges"][0]["changes"]], ["walzer_source_sha256"])
        softer = render(store, self.source, [0.2, 0.2], first["id"])
        self.assertNotEqual(first["pcm_sha256"], softer["pcm_sha256"])
        self.assertEqual(store.track(softer["id"])["recipe"]["walzer_intensity"], [0.2, 0.2])
        self.assertEqual(store.audio_path(first["id"]).read_bytes(), store.audio_path(again["id"]).read_bytes())
        store.import_existing()
        self.assertEqual(len(store.snapshot()["tracks"]), 4)

    def test_invalid_score_has_no_take_or_partial_audio(self):
        for source, levels in [(self.source, [1.5]), ("export default song(", [1])]:
            with self.assertRaises(ValueError):
                render(self.store, source, levels)
        self.assertEqual(self.store.snapshot()["tracks"], [])
        self.assertEqual(list(self.store.outputs.rglob("*.wav")), [])

    score = "X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nV:1\nCDEF|\nV:2\n[CEG]4|"

    def test_render_score_voices_and_reject_code_at_studio_boundary(self):
        data = {"abc": self.score, "sound": "pluck", "voices": [1]}
        part = render_score(self.store, data)
        track = self.store.track(part["id"])
        self.assertEqual(track["recipe"]["abc"], self.score)
        self.assertEqual(part["notes"], 3)
        self.assertEqual(part["tracks"], ["Voice 2"])
        self.assertEqual(render_score(self.store, {"abc": self.score})["notes"], 7)
        for bad in ({"program": self.source}, {"voices": []}, {"voices": [-1]}, {"sound": "unknown"}):
            with self.assertRaises(ValueError):
                render_score(self.store, {**data, **bad})
        self.assertEqual(len(self.store.snapshot()["tracks"]), 2)

    @unittest.skipUnless(shutil.which("ffmpeg"), "Mixing needs FFmpeg")
    def test_mix_samples_offset_stereo_and_both_endings(self):
        def samples(path):
            with wave.open(str(path)) as f:
                self.assertEqual((f.getframerate(), f.getnchannels(), f.getsampwidth()), (48000, 2, 2))
                return array("h", f.readframes(f.getnframes()))

        store = self.store
        part = render_score(store, {"abc": self.score})
        layer = samples(store.audio_path(part["id"]))
        self.assertGreater(max(layer), 100)
        for frames in (48000, 4 * 48000):
            with self.subTest(frames=frames):
                # Independent left and right values expose folds to mono and swapped channels.
                path = store.outputs / f"backing-{frames}.wav"
                with wave.open(str(path), "wb") as f:
                    f.setparams((2, 2, 48000, frames, "NONE", "NONE"))
                    f.writeframes(array("h", [6000, -4000] * frames).tobytes())
                base = store.add_track(path, {"title": "Base", "seed": "1", "style": "jazz"}, {})
                backing = samples(path)
                data = {"base": base, "layer": part["id"], "balance": .25, "offset": .123}
                result = mix(store, data)
                actual = samples(store.audio_path(result["id"]))
                shift = 2 * round(48000 * data["offset"])
                self.assertEqual(len(actual), max(len(layer) + shift, len(backing)))
                expected = (0.75 * (backing[i] if i < len(backing) else 0)
                            + 0.25 * (layer[i-shift] if 0 <= i-shift < len(layer) else 0)
                            for i in range(len(actual)))
                self.assertLessEqual(max(abs(a - b) for a, b in zip(actual, expected)), 1)
                self.assertEqual(samples(path), backing)
                self.assertEqual(samples(store.audio_path(part["id"])), layer)
                recipe = store.track(result["id"])["recipe"]
                self.assertEqual(recipe["parent_track_id"], base)
                self.assertEqual(recipe["walzer_layer_id"], part["id"])
                self.assertEqual(recipe["walzer_mix"], {"balance": .25, "offset": .123})
                for change in ({"offset": 8}, {"balance": 1}, {"layer": base}, {"base": part["id"], "layer": base}):
                    with self.assertRaises(ValueError):
                        mix(store, {**data, **change})


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("node") and (ROOT / "node_modules/walzerjs").exists(),
                     "Install Node, npm dependencies and FFmpeg")
class WalzerOperationsTests(OperationFixture):
    def test_studio_and_agent_share_discoverable_render_and_mix_routes(self):
        catalog = describe()["agent_surface"]["operations"]

        def invoke(name, body):
            operation = catalog[name]
            conforms(body, operation["input_schema"])
            status, reply = self.request(operation["method"], operation["path"], body)
            self.assertEqual(status, 201, reply)
            conforms(reply, operation["output_schema"])
            return reply["id"]

        bass = invoke("walzer.render", {"abc": WalzerTests.score, "sound": "bass", "voices": [0]})
        keys = invoke("walzer.render", {"abc": WalzerTests.score, "voices": [1]})
        result = invoke("walzer.mix", {"base": bass, "layer": keys, "offset": 0.125})
        self.assertEqual(self.store.track(result)["recipe"]["walzer_mix"], {"balance": 0.35, "offset": 0.125})
        self.assertEqual({edge["kind"] for edge in self.store.lineage(result)["edges"]}, {"variation", "layer"})
        status, _ = self.request("POST", catalog["walzer.render"]["path"], {"program": "1+1"})
        self.assertTrue(400 <= status < 500)
        self.assertEqual(len(self.store.snapshot()["tracks"]), 3)
