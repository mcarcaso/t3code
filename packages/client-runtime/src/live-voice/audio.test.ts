import { expect, it } from "vite-plus/test";
import { encodePcm16Base64, resampleMonoPcm } from "./audio.ts";

it("preserves capture duration and level for 16 kHz and 24 kHz provider inputs", () => {
  const source = new Float32Array(480).fill(0.5);
  for (const rate of [16_000, 24_000]) {
    const audio = resampleMonoPcm(source, 48_000, rate);
    expect(audio.length / rate).toBe(source.length / 48_000);
    expect([...audio].every((sample) => sample === 0.5)).toBe(true);
  }
  expect(resampleMonoPcm(source, 48_000, 48_000)).toBe(source);
  const upsampled = resampleMonoPcm(new Float32Array([0, 1, 0]), 16_000, 32_000);
  expect([...upsampled]).toEqual([0, 0.5, 1, 0.5, 0, 0]);
  expect(() => resampleMonoPcm(source, 48_000, 0)).toThrow();
});

it("encodes clamped mono samples as little-endian PCM16 base64", () => {
  const decode = (base64: string) => {
    const bytes = Uint8Array.from(globalThis.atob(base64), (char) => char.charCodeAt(0));
    return [...new Int16Array(bytes.buffer)];
  };
  expect(decode(encodePcm16Base64(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2])))).toEqual([
    0, 32_767, -32_768, 16_383, -16_384, 32_767, -32_768,
  ]);
  expect(encodePcm16Base64(new Float32Array([1]))).toBe("/38=");
  expect(encodePcm16Base64(new Float32Array())).toBe("");
  const long = encodePcm16Base64(new Float32Array(0x8000 + 3).fill(0.25));
  expect(decode(long)).toHaveLength(0x8000 + 3);
  expect(new Set(decode(long))).toEqual(new Set([8_191]));
});
