/**
 * Deterministic randomness for the brush engine. Never use Math.random in
 * rendering: the same stroke must give the same pixels in the browser and in
 * Node, on replay, undo and export.
 */

/** 32-bit FNV-1a hash of a string. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Integer hash of up to three ints (a variant of the "lowbias32" mixer). */
export function hashInts(a: number, b = 0, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash to a float in [0, 1). */
export const hash01 = (a: number, b = 0, c = 0) => hashInts(a, b, c) / 4294967296;

/** mulberry32: small, fast seeded PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** 1D value noise in [0, 1), smooth, one feature per unit of x. */
export function valueNoise1D(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = smooth(x - i);
  const a = hash01(i, seed);
  const b = hash01(i + 1, seed);
  return a + (b - a) * f;
}

/** Two octaves of 1D value noise, in [0, 1). */
export function fbm1D(x: number, seed: number): number {
  return (valueNoise1D(x, seed) * 2 + valueNoise1D(x * 2.13 + 17.3, seed ^ 0x5bd1e995)) / 3;
}

/** 2D value noise in [0, 1), one feature per unit. */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash01(ix, iy, seed);
  const b = hash01(ix + 1, iy, seed);
  const c = hash01(ix, iy + 1, seed);
  const d = hash01(ix + 1, iy + 1, seed);
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

/**
 * A square, seamlessly tiling noise texture (values 0..1) of `size`×`size`
 * (a power of two), built from periodic value noise with `cell` px features.
 * `octaves` > 1 adds finer detail. Sample with `tile[(y & m) * size + (x & m)]`
 * where m = size − 1.
 */
export function makeNoiseTile(size: number, cell: number, seed: number, octaves = 1): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const c = Math.max(1, cell / 2 ** o);
    const period = Math.max(1, Math.round(size / c));
    const s = seed + o * 7919;
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * period;
      const iy = Math.floor(gy);
      const fy = smooth(gy - iy);
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * period;
        const ix = Math.floor(gx);
        const fx = smooth(gx - ix);
        const x1 = (ix + 1) % period;
        const y1 = (iy + 1) % period;
        const a = hash01(ix, iy, s);
        const b = hash01(x1, iy, s);
        const c2 = hash01(ix, y1, s);
        const d = hash01(x1, y1, s);
        const top = a + (b - a) * fx;
        const bot = c2 + (d - c2) * fx;
        out[y * size + x] += (top + (bot - top) * fy) * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

const tileCache = new Map<string, Float32Array>();

/** Cached `makeNoiseTile` (the tiles are shared by all strokes). */
export function noiseTile(size: number, cell: number, seed: number, octaves = 1): Float32Array {
  const key = `${size}|${cell}|${seed}|${octaves}`;
  let t = tileCache.get(key);
  if (!t) {
    t = makeNoiseTile(size, cell, seed, octaves);
    tileCache.set(key, t);
  }
  return t;
}
