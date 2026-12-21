import { note, song } from "walzerjs";

const ripple = note("a4 e5 c5 b4 a4 ~ [e5 g5] ~").sound("sine").gain(0.62).room(0.3);
const bass = note("a2 ~ e3 g2").sound("triangle").gain(0.42);
const echo = note("~ c6 ~ [g5 e5]").sound("sine").gain(0.31).pan(0.7);

export default song(
  { title: "River Steps", bpm: 112, bars: 2, seed: 42 },
  { ripple, 0.35: { bass }, 0.8: { echo } },
);
