import type { Context2DLike } from "./canvas-types.js";
import type { Medium } from "./media.js";
import { hash01, noiseTile } from "./noise.js";
import { fineToothTile, paperTile, PAPER_TILE, type Paper } from "./paper.js";
import type { SurfaceMap } from "./surface.js";
import { clamp01 } from "./util.js";

/**
 * Finishing pass: turns the painted canvas into a picture of a real painting.
 * It lights the whole paint surface at once (the thickness map every stroke
 * builds up, see surface.ts) and shows the ground everywhere: a woven canvas
 * under oil, the paper's tooth under the other media, also where nothing is
 * painted.
 *
 * - Relief: the slope of paint + ground is shaded towards one light, so
 *   stacked strokes form ridges and the ground's weave or tooth shows
 *   through thin paint and bare areas; thick paint buries the weave.
 * - Cast shadows: thick paint throws a short shadow away from the light.
 * - Sheen: oil catches a little specular light on the slopes facing it.
 * - Watercolor paper buckles a little where it was wetted (broad, soft light).
 *
 * The pass only reads the source pixels and the surface; it never changes the
 * painting itself, so undo, replay and what Claude sees stay as they were.
 * It is deterministic (canvas-fixed tiles, no randomness).
 */

export type Ground = "canvas" | "paper" | "none";

export interface FinishOptions {
  /** The picture's medium: picks the ground and how much the surface shows. */
  medium: Medium;
  /** Paper of the picture (paper grounds). Default smooth. */
  paper?: Paper;
  /** Ground override; default from the medium (oil and dry brush on canvas, the rest on paper). */
  ground?: Ground;
  /** Direction the light comes from, degrees clockwise from the top (default 315 = upper left). */
  lightAngle?: number;
  /** Overall strength, 0..2 (default 1). */
  strength?: number;
}

/** Ground of a medium: oils and dry brush on canvas, the rest on paper. */
export function defaultGround(medium: Medium): Ground {
  return medium === "oil" || medium === "dry" ? "canvas" : "paper";
}

interface FinishParams {
  /** Shading per unit of paint slope. */
  paint: number;
  /** Relief of the ground (weave / tooth) in bare areas. */
  ground: number;
  /** Paint thickness that buries the ground completely. */
  bury: number;
  /** Cast shadow strength. */
  shadow: number;
  /** Specular sheen. */
  sheen: number;
  /** Paper buckling (broad, soft light), watercolor. */
  cockle: number;
}

const PARAMS: Record<Medium, FinishParams> = {
  oil: { paint: 0.9, ground: 0.13, bury: 1.6, shadow: 0.35, sheen: 0.18, cockle: 0 },
  dry: { paint: 0.8, ground: 0.13, bury: 1.4, shadow: 0.25, sheen: 0.05, cockle: 0 },
  pastel: { paint: 0.6, ground: 0.1, bury: 0.5, shadow: 0.1, sheen: 0, cockle: 0 },
  charcoal: { paint: 0.5, ground: 0.09, bury: 2, shadow: 0, sheen: 0, cockle: 0 },
  pencil: { paint: 0.5, ground: 0.08, bury: 2, shadow: 0, sheen: 0, cockle: 0 },
  ink: { paint: 0, ground: 0.08, bury: 2, shadow: 0, sheen: 0, cockle: 0.4 },
  watercolor: { paint: 0, ground: 0.1, bury: 2, shadow: 0, sheen: 0, cockle: 1 },
  digital: { paint: 0, ground: 0.05, bury: 2, shadow: 0, sheen: 0, cockle: 0 },
};

const WEAVE = 256;
let weaveCache: Float32Array | null = null;

/**
 * A plain-weave canvas as a seamless 256×256 height tile (0..1): threads 4 px
 * apart, each thread over one and under the next, with uneven thread
 * thickness and slubs.
 */
export function weaveTile(): Float32Array {
  if (weaveCache) return weaveCache;
  const S = WEAVE;
  const P = 4;
  const n = S / P;
  const slub = noiseTile(S, 24, 7211, 2);
  const fine = noiseTile(S, 2, 7213, 1);
  const t = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const ty = Math.floor(y / P);
    const fy = (y + 0.5) / P - ty; // 0..1 across the weft thread
    for (let x = 0; x < S; x++) {
      const tx = Math.floor(x / P);
      const fx = (x + 0.5) / P - tx; // 0..1 across the warp thread
      // Thread thickness varies per thread.
      const wWarp = 0.75 + 0.35 * hash01(tx % n, 1, 7219);
      const wWeft = 0.75 + 0.35 * hash01(ty % n, 2, 7219);
      // Which thread is on top alternates (plain weave).
      const warpUp = ((tx + ty) & 1) === 0;
      // Profile across a thread (rounded), and along it (it dips where it goes under).
      const across = (f: number, w: number) => Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (f - 0.5) / w + 0.5))));
      const warp = across(fx, wWarp) * (0.55 + 0.45 * Math.sin(Math.PI * fy)) * (warpUp ? 1 : 0.55);
      const weft = across(fy, wWeft) * (0.55 + 0.45 * Math.sin(Math.PI * fx)) * (warpUp ? 0.55 : 1);
      const k = y * S + x;
      const h = Math.max(warp, weft) * (0.8 + 0.4 * slub[k]) + 0.12 * (fine[k] - 0.5);
      t[k] = clamp01(h);
    }
  }
  weaveCache = t;
  return t;
}

/** Box blur (radius r) of a W×H float map, separable. */
function boxBlur(src: Float32Array, W: number, H: number, r: number): Float32Array {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = acc * inv;
      acc += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = acc * inv;
      acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

/**
 * Paint the finished picture of `src` onto `dst` (both W×H; they may be the
 * same context). `surface` is the canvas's paint surface (renderer.surface),
 * or null for flat paint (only the ground shows).
 */
export function finishPainting(src: Context2DLike, dst: Context2DLike, surface: SurfaceMap | null, opts: FinishOptions): void {
  const W = src.canvas.width;
  const H = src.canvas.height;
  const img = src.getImageData(0, 0, W, H);
  const out = dst === src ? img : dst.createImageData(W, H);
  finishPixels(img.data, out.data, W, H, surface && surface.width === W && surface.height === H ? surface : null, opts);
  dst.putImageData(out, 0, 0);
}

/** finishPainting on raw RGBA pixels (src and out may be the same array). */
export function finishPixels(
  src: Uint8ClampedArray,
  out: Uint8ClampedArray,
  W: number,
  H: number,
  surface: SurfaceMap | null,
  opts: FinishOptions,
): void {
  const P = PARAMS[opts.medium] ?? PARAMS.digital;
  const strength = Math.max(0, Math.min(2, opts.strength ?? 1));
  const ground = opts.ground ?? defaultGround(opts.medium);
  const paper = opts.paper ?? "smooth";
  const ang = (((opts.lightAngle ?? 315) % 360) * Math.PI) / 180;
  // Unit vector towards the light (y down).
  const lx = Math.sin(ang);
  const ly = -Math.cos(ang);

  // Ground relief tile: woven canvas, the paper's tooth, or none.
  let gTile: Float32Array | null = null;
  let gSize = 0;
  if (ground === "canvas") {
    gTile = weaveTile();
    gSize = WEAVE;
  } else if (ground === "paper") {
    // Valley depth → height (peaks high). Smooth paper: the fine tooth, gentler.
    const t = paperTile(paper);
    gTile = t ?? fineToothTile();
    gSize = PAPER_TILE;
  }
  const gm = gSize - 1;
  const gSign = ground === "paper" ? -1 : 1; // paper tiles hold valley depth
  const gGain = P.ground * (ground === "paper" && paper === "smooth" ? 0.55 : 1) * strength;
  const cockle = P.cockle * strength;
  const low = cockle > 0 ? noiseTile(512, 160, 7229, 2) : null;
  // The ground shows unevenly: more in some places (scraped, thinly primed), less in others.
  const patch = gTile ? noiseTile(512, 96, 7237, 2) : null;

  // Paint height, smoothed a little (the map is per pixel and aliased).
  const paint = surface && (P.paint > 0 || P.shadow > 0) ? boxBlur(surface.data, W, H, 1) : null;
  const pGain = P.paint * strength;
  const shadow = P.shadow * strength;
  const sheen = P.sheen * strength;
  const bury = P.bury;

  // Total height: paint + the ground where the paint is thin.
  const ht = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const gy = (y & gm) * gSize;
    for (let x = 0; x < W; x++) {
      const j = y * W + x;
      const p = paint ? paint[j] : 0;
      let h = p * pGain;
      if (gTile) {
        const g = gTile[gy + (x & gm)];
        const vis = 1 - clamp01(p / bury);
        const pv = 0.35 + 1.1 * patch![((y & 511) << 9) + (x & 511)];
        h += gSign * (g - 0.5) * gGain * vis * vis * pv;
      }
      ht[j] = h;
    }
  }

  // Light from the slope (±1 px), cast shadows from thick paint towards the light.
  const steps = shadow > 0 ? [2, 4, 7] : [];
  const rise = 0.06; // how much higher than the light ray paint must be to shade
  for (let y = 0; y < H; y++) {
    const ya = y > 0 ? y - 1 : y;
    const yb = y < H - 1 ? y + 1 : y;
    for (let x = 0; x < W; x++) {
      const j = y * W + x;
      const xa = x > 0 ? x - 1 : x;
      const xb = x < W - 1 ? x + 1 : x;
      const sx = (ht[y * W + xb] - ht[y * W + xa]) / Math.max(1, xb - xa);
      const sy = (ht[yb * W + x] - ht[ya * W + x]) / Math.max(1, yb - ya);
      // Facing the light = height falls towards it.
      let lit = -(lx * sx + ly * sy) * 3;
      if (low) {
        // Buckled paper: broad, gentle undulation.
        const k1 = ((y & 511) << 9) + (x & 511);
        const k2 = ((y & 511) << 9) + ((x + 3) & 511);
        const k3 = (((y + 3) & 511) << 9) + (x & 511);
        lit += -(lx * (low[k2] - low[k1]) + ly * (low[k3] - low[k1])) * 6 * cockle;
      }
      let shade = 0;
      if (shadow > 0 && paint) {
        const h0 = ht[j];
        for (const s of steps) {
          const px = Math.round(x + lx * s);
          const py = Math.round(y + ly * s);
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          const d = ht[py * W + px] - h0 - rise * s * pGain;
          if (d > shade) shade = d;
        }
        shade = Math.min(0.35, shade * shadow * 1.5);
      }
      const i = j * 4;
      let r = src[i];
      let g = src[i + 1];
      let b = src[i + 2];
      if (lit > 0) {
        const k = Math.min(0.35, lit);
        r += (255 - r) * k;
        g += (255 - g) * k;
        b += (255 - b) * k;
      } else if (lit < 0) {
        const k = 1 + Math.max(-0.35, lit);
        r *= k;
        g *= k;
        b *= k;
      }
      if (sheen > 0 && lit > 0.06) {
        const sp = Math.min(0.25, (lit - 0.06) * (lit - 0.06) * 12 * sheen);
        r += (255 - r) * sp;
        g += (255 - g) * sp;
        b += (255 - b) * sp;
      }
      if (shade > 0) {
        r *= 1 - shade;
        g *= 1 - shade;
        b *= 1 - shade;
      }
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = src[i + 3];
    }
  }
}
