/** Blurred and bilinearly sampled masks (internal helpers of the effects). */

/** A blurred mask on a downsampled grid (see blurMask). */
export interface BlurGrid {
  g: Float32Array;
  gw: number;
  gh: number;
  step: number;
}

/**
 * Box-blurred copy of a mask (channel 0 of RGBA data, w×h), radius ~r px,
 * computed on a grid downsampled by `step` (clamp-to-edge). Sample it with
 * `sampleGrid`.
 */
export function blurMask(data: Uint8ClampedArray, w: number, h: number, r: number): BlurGrid {
  const step = Math.max(1, Math.floor(r / 3));
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const g = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let sum = 0;
      let cnt = 0;
      for (let yy = y * step; yy < Math.min(h, (y + 1) * step); yy++)
        for (let xx = x * step; xx < Math.min(w, (x + 1) * step); xx++) {
          sum += data[(yy * w + xx) * 4];
          cnt++;
        }
      g[y * gw + x] = sum / (255 * cnt);
    }
  }
  const rr = Math.max(1, Math.round(r / step / 2));
  const tmp = new Float32Array(gw * gh);
  // Two box passes in each direction ≈ a tent filter of radius ~r.
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sum = 0;
        for (let k = -rr; k <= rr; k++) sum += g[y * gw + Math.min(gw - 1, Math.max(0, x + k))];
        tmp[y * gw + x] = sum / (2 * rr + 1);
      }
    }
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sum = 0;
        for (let k = -rr; k <= rr; k++) sum += tmp[Math.min(gh - 1, Math.max(0, y + k)) * gw + x];
        g[y * gw + x] = sum / (2 * rr + 1);
      }
    }
  }
  return { g, gw, gh, step };
}

/** Bilinear sample of a blurred grid at layer pixel (x, y) (pixel centres at +0.5). */
export function sampleGrid(b: BlurGrid, x: number, y: number): number {
  const fx = Math.min(b.gw - 1, Math.max(0, x / b.step - 0.5));
  const fy = Math.min(b.gh - 1, Math.max(0, y / b.step - 0.5));
  const ix = Math.min(b.gw - 2, Math.floor(fx));
  const iy = Math.min(b.gh - 2, Math.floor(fy));
  if (ix < 0 || iy < 0) return b.g[Math.max(0, iy) * b.gw + Math.max(0, ix)];
  const tx = fx - ix;
  const ty = fy - iy;
  const i = iy * b.gw + ix;
  const top = b.g[i] + (b.g[i + 1] - b.g[i]) * tx;
  const bot = b.g[i + b.gw] + (b.g[i + b.gw + 1] - b.g[i + b.gw]) * tx;
  return top + (bot - top) * ty;
}

/** Bilinear sample of a mask (channel 0 of RGBA data, w×h) at (x, y), clamp-to-edge, 0..1. */
export function sampleMask(d: Uint8ClampedArray, w: number, h: number, x: number, y: number): number {
  const fx = Math.min(w - 1, Math.max(0, x - 0.5));
  const fy = Math.min(h - 1, Math.max(0, y - 0.5));
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const ix1 = Math.min(w - 1, ix + 1);
  const iy1 = Math.min(h - 1, iy + 1);
  const tx = fx - ix;
  const ty = fy - iy;
  const a = d[(iy * w + ix) * 4];
  const b = d[(iy * w + ix1) * 4];
  const c = d[(iy1 * w + ix) * 4];
  const e = d[(iy1 * w + ix1) * 4];
  const top = a + (b - a) * tx;
  const bot = c + (e - c) * tx;
  return (top + (bot - top) * ty) / 255;
}
