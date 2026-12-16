import { expect, test } from "bun:test";
import { Downsampler, toPcm16 } from "../web/audio.js";

function noise(length: number, seed = 7) {
  let state = seed;
  return Float32Array.from({ length }, () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 30 - 1;
  });
}

for (const rate of [44_100, 48_000]) {
  test(`streaming ${rate} Hz in phone-sized pieces gives the same 16 kHz audio as one pass`, () => {
    const input = noise(rate * 2);
    const whole = new Downsampler(rate);
    const reference = [...whole.push(input), ...whole.flush()];
    const streaming = new Downsampler(rate);
    const pieces: number[] = [];
    for (let at = 0; at < input.length; at += 960) pieces.push(...streaming.push(input.subarray(at, at + 960)));
    pieces.push(...streaming.flush());
    expect(pieces.length).toBe(Math.floor(input.length / (rate / 16_000)));
    expect(pieces.length).toBe(reference.length);
    expect(Math.max(...pieces.map((value, i) => Math.abs(value - reference[i])))).toBeLessThan(1e-6);
  });
}

test("keeps only the input the next samples need", () => {
  const streaming = new Downsampler(48_000);
  for (let i = 0; i < 500; i++) streaming.push(noise(960, i));
  expect(streaming.input.length).toBeLessThan(200);
});

test("turns samples into 16-bit PCM and clips what is out of range", () => {
  expect([...toPcm16(Float32Array.from([0, 1, -1, 2, -2, 0.5]))]).toEqual([0, 32767, -32768, 32767, -32768, 16383]);
});
