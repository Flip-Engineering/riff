// Command-line composition only. Studio never evaluates a take's stored source.
// A program is a local input chosen by the musician, like a script run with node.
import { readFile, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import abc from "abcjs";
import { compileProgram, evaluate, note, song, validateScore } from "walzerjs";

const packageFile = createRequire(import.meta.url).resolve("walzerjs/package.json");
const engineFile = join(dirname(packageFile), "public/engine/music-engine.wasm");
const rate = 48000;

// The same ABCJS sequencer Riff uses for the notation editor handles repeats,
// ties, chord voicings, pickup measures and rests. Preserve its event times.
// This branch takes notation as data. Only the local CLI accepts JS programs.
function fromNotation({abc: notation, title, voices, sound}) {
  const tune = abc.parseOnly(notation)[0];
  if (!tune) throw new Error("Choose a score with notes first.");
  const sequence = tune.setUpAudio({});
  const tracks = [];
  for (const [index, events] of sequence.tracks.entries()) {
    if (voices && !voices.includes(index)) continue;
    const notes = events.filter(e => e.cmd === "note");
    if (notes.length) tracks.push({ name: "Voice " + (index + 1), notes });
  }
  if (!tracks.length) throw new Error("Choose at least one voice with notes.");
  const bpm = sequence.tempo;
  const seconds = 240 / bpm;
  const end = tracks.reduce((end, part) =>
    part.notes.reduce((n, e) => Math.max(n, e.start + e.duration), end), sequence.totalDuration || 0);
  const bars = Math.ceil(end);
  const patch = note("60").sound(sound).room(0.18);
  const program = song({title, bpm, bars, loop: false, tail: 0.4},
    Object.fromEntries(tracks.map(t => [t.name, patch])));
  const result = compileProgram(program);
  const { score } = result;
  const voice = score.events[0];
  const level = 0.55 / Math.sqrt(tracks.length);
  score.events = tracks.flatMap((part, track) => part.notes.map(event => ({
    ...voice, track, note: event.pitch, t: event.start * seconds,
    d: Math.max(0.01, (event.duration - (event.gap || 0)) * seconds),
    p: {...voice.p, gain: level * (event.volume ?? 100) / 127},
  }))).sort((a, b) => a.t - b.t);
  const issues = validateScore(score);
  if (issues.length) throw new Error(issues.join(", "));
  return {program, result, duration: end * seconds};
}

async function render(source, destination, levels, mode) {
  let program, result, duration;
  if (mode === "abc") {
    ({ program, result, duration } = fromNotation(JSON.parse(source)));
  } else if (mode === "program") {
    program = evaluate(source);
    result = compileProgram(program);
  } else {
    throw new Error("Choose notation or a local composition.");
  }
  const { score, sources, warnings } = result;
  if (warnings.length) throw new Error(warnings.join("\n"));
  if (Object.keys(sources).length || result.needs?.length || result.needsMaps?.length ||
      result.needsOptIn?.length || result.deferred.length) {
    throw new Error("This score needs external samples. Choose Walzer synthesizers for offline rendering.");
  }
  if (!score.events.length) throw new Error("The score contains no notes.");
  if (program.loop === false && levels.length > 1) throw new Error("A one-shot score plays once.");
  const { instance } = await WebAssembly.instantiate(await readFile(engineFile), {});
  const engine = instance.exports;
  const handle = engine.music_new();
  const bytes = Buffer.from(JSON.stringify(score));
  const ptr = engine.music_alloc(bytes.length);
  new Uint8Array(engine.memory.buffer, ptr, bytes.length).set(bytes);
  const error = engine.music_load(handle, ptr, bytes.length, rate);
  engine.music_free(ptr, bytes.length);
  if (error) {
    const start = engine.music_error_ptr(handle);
    throw new Error(Buffer.from(engine.memory.buffer, start, engine.music_error_len(handle)).toString());
  }

  const frames = Math.round((duration ?? score.seconds) * rate);
  const tail = program.loop === false ? Math.round((program.tail ?? 0) * rate) : 0;
  const samples = await open(destination, "wx", 0o600);
  let peak = 0;
  try {
    for (const [index, intensity] of levels.entries()) {
      engine.music_intensity(handle, intensity);
      let left = frames + (index === levels.length - 1 ? tail : 0);
      while (left > 0) {
        const count = Math.min(4096, left);
        const block = engine.music_render(handle, count);
        if (!block) throw new Error("Walzer could not render this block.");
        const floats = new Float32Array(engine.memory.buffer, block, count * 2);
        const pcm = Buffer.allocUnsafe(floats.length * 2);
        for (let i = 0; i < floats.length; i++) {
          const value = Math.round(floats[i] * 32768);
          if (!Number.isFinite(value)) throw new Error("Non-finite audio sample.");
          peak = Math.max(peak, Math.abs(value));
          pcm.writeInt16LE(Math.max(-32768, Math.min(32767, value)), i * 2);
        }
        await samples.writeFile(pcm);
        left -= count;
      }
    }
  } finally {
    engine.music_destroy(handle);
    await samples.close();
  }
  if (peak === 0) throw new Error("The render is silent. Check the score, track levels and intensity.");
  const { version } = JSON.parse(await readFile(packageFile, "utf8"));
  return { version, title: score.title, seed: score.seed, bars: score.cycles, bpm: program.bpm,
    passFrames: frames, levels, tracks: score.tracks.map(t => t.name), notes: score.events.length, rate,
    frames: frames * levels.length + tail };
}

try {
  const [input, output, levels, mode] = process.argv.slice(2);
  const report = await render(await readFile(input, "utf8"), output, JSON.parse(levels), mode);
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
