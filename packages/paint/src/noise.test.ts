import { describe, expect, it } from "vitest";
import { fbm1D, hashString, makeNoiseTile, mulberry32, valueNoise1D, valueNoise2D } from "./noise.js";

describe("seeded noise", () => {
  it("PRNG is deterministic per seed and in [0, 1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(Array.from({ length: 1000 }, () => b())).toEqual(xs);
    expect(Array.from({ length: 1000 }, () => c())).not.toEqual(xs);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it("hashString is stable", () => {
    expect(hashString("vanbot")).toBe(hashString("vanbot"));
    expect(hashString("vanbot")).not.toBe(hashString("vanbou"));
  });

  it("value noise is continuous, in range and seed dependent", () => {
    for (let x = 0; x < 20; x += 0.01) {
      const v = valueNoise1D(x, 1);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      expect(Math.abs(valueNoise1D(x + 0.001, 1) - v)).toBeLessThan(0.01);
      expect(fbm1D(x, 3)).toBe(fbm1D(x, 3));
    }
    expect(valueNoise2D(3.3, 4.4, 1)).not.toBe(valueNoise2D(3.3, 4.4, 2));
  });

  it("noise tiles wrap seamlessly", () => {
    const size = 64;
    const t = makeNoiseTile(size, 8, 5, 2);
    let maxJump = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = t[y * size + x];
        const right = t[y * size + ((x + 1) % size)];
        const down = t[((y + 1) % size) * size + x];
        maxJump = Math.max(maxJump, Math.abs(v - right), Math.abs(v - down));
      }
    }
    expect(maxJump).toBeLessThan(0.25); // no seam at the wrap-around
  });
});
