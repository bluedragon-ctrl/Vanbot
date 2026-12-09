import type { CanvasLike, Context2DLike } from "../canvas-types.js";
import { textureScale, type MediumParams } from "../media.js";
import { noiseTile } from "../noise.js";
import { renderCoverage, stampRects } from "../mask.js";
import { fineToothTile, PAPER_PARAMS, paperTile } from "../paper.js";
import type { SanitizedStroke } from "../schema.js";
import { clamp01, parseHex, smoothstep } from "../util.js";
import { NEUTRAL_DENSITY, paintBristles } from "./bristles.js";
import { blurMask, sampleGrid, sampleMask } from "./grid.js";
import { impastoHeight, impastoLight, impastoStrength } from "./impasto.js";
import { raggedEnd, raggedKeep, type RaggedEnd } from "./ragged.js";
import type { EffectStamp, TexturedRenderDeps } from "./types.js";
import { RHO_MAX, RHO_MIN, RHO_STEPS, rhoTable, spreadTiles, whiteCover, type WetMap } from "./watercolor.js";

/** Shared canvas-fixed noise tiles (fine grain, mid-size edge noise, large blotches). */
const tiles = () => ({
  fine: noiseTile(256, 2, 11, 2),
  mid: noiseTile(256, 10, 37, 2),
  low: noiseTile(512, 128, 23, 3),
});

/** A stroke painted on its own layer, ready to composite. */
export interface PaintedLayer {
  layer: CanvasLike;
  bx: number;
  by: number;
  bw: number;
  bh: number;
  /** How far paint may reach beyond the stamps (spread, bleed), px. */
  pad: number;
  /** Wetness this stroke leaves on the paper (bw×bh), or null. */
  wet: Uint8Array | null;
  /** The layer's pixels (bw×bh RGBA), for the paint surface. */
  pixels: Uint8ClampedArray;
}

export function compositeLayer(ctx: Context2DLike, stroke: SanitizedStroke, P: MediumParams, layer: CanvasLike, b: { bx: number; by: number; bw: number; bh: number }) {
  const { bx, by, bw, bh } = b;
  ctx.save();
  if (P.blend === "multiply") {
    // A glaze, except for the share of near-white paint that covers.
    const cover = whiteCover(stroke.color);
    if (cover < 1) {
      ctx.globalAlpha = stroke.opacity * (1 - cover);
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(layer, bx, by, bw, bh);
    }
    if (cover > 0) {
      ctx.globalAlpha = stroke.opacity * cover;
      ctx.globalCompositeOperation = "source-over";
      ctx.drawImage(layer, bx, by, bw, bh);
    }
  } else {
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(layer, bx, by, bw, bh);
  }
  ctx.restore();
}

export function commitWet(map: WetMap, L: PaintedLayer) {
  const w = L.wet!;
  for (let py = 0; py < L.bh; py++) {
    const row = (L.by + py) * map.width + L.bx;
    for (let px = 0; px < L.bw; px++) {
      const v = w[py * L.bw + px];
      if (v > map.data[row + px]) map.data[row + px] = v;
    }
  }
  map.version = (map.version ?? 0) + 1;
}

/** Paint the first n stamps of a stroke onto a layer of its own (all effects, not composited). */
export function paintLayer(
  W: number,
  H: number,
  stroke: SanitizedStroke,
  n: number,
  all: EffectStamp[],
  P: MediumParams,
  seed: number,
  deps: TexturedRenderDeps,
): PaintedLayer | null {
  const tip = deps.tip;
  const ts = textureScale(stroke.texture);
  const w0 = Math.max(stroke.width, stroke.widthEnd);
  // Wandering edge: up to this many px in or out (the layer grows by it).
  const spreadA = P.spread > 0 ? Math.min(18, P.spread * ts * w0) : 0;
  // Wet-in-wet: the paint bleeds up to ~this far into wet paint around it.
  const wetMap = deps.wet && deps.wet.width === W && deps.wet.height === H ? deps.wet : null;
  const wetIn = stroke.wet && wetMap ? wetMap : null;
  const bleed = wetIn ? Math.min(40, Math.max(8, 5 + 0.35 * w0)) : 0;
  const reach = spreadA + bleed;
  const pad = reach > 0.5 ? Math.ceil(reach) + 1 : 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const rects = stampRects(all, n, tip);
  for (const r of rects) {
    if (r.x < x0) x0 = r.x;
    if (r.y < y0) y0 = r.y;
    if (r.x + r.w > x1) x1 = r.x + r.w;
    if (r.y + r.h > y1) y1 = r.y + r.h;
  }
  const bx = Math.max(0, Math.floor(x0) - pad);
  const by = Math.max(0, Math.floor(y0) - pad);
  const bw = Math.min(W, Math.ceil(x1) + pad) - bx;
  const bh = Math.min(H, Math.ceil(y1) + pad) - by;
  if (bw <= 0 || bh <= 0) return null;

  // 1. Coverage mask (max of all stamps), reduced resolution for big brushes.
  const scale = deps.scale ?? 1;
  for (const r of rects) {
    r.x -= bx;
    r.y -= by;
  }
  const { layer, ctx: lctx, img: cov } = renderCoverage(deps.factory, tip.canvas, rects, bw, bh, scale, stroke);
  const cd0 = cov.data;

  // 2. Bristle layer: strips rotated to the path, latest stamp on top.
  const bri = paintBristles(deps.factory, deps.bristles(stroke, P, seed), all, n, { bx, by, bw, bh }, scale, w0, P);

  // 3. Per pixel: colour and alpha.
  const edge = Math.min(1, P.edgeNoise * ts);
  const grain = Math.min(0.95, P.grain * ts);
  const wash = Math.min(0.9, P.wash * ts);
  const colorVar = P.colorVar * ts;
  const bristleVar = P.bristleColorVar * ts;
  const { fine, mid, low } = tiles();
  const ox = seed & 1023;
  const oy = (seed >>> 10) & 1023;
  const [r1, g1, b1] = parseHex(stroke.color);
  const [r2, g2, b2] = stroke.color2 ? parseHex(stroke.color2) : [r1, g1, b1];
  const mix2 = stroke.color2 ? 0.85 : 0;
  const paperP = PAPER_PARAMS[stroke.paper ?? "smooth"];
  const paper = paperTile(stroke.paper ?? "smooth");
  const pgrain = Math.min(0.95, grain * (P.blend === "multiply" ? 1 : paperP.grain));
  const wet = P.blend === "multiply";
  const wetEdge = P.wetEdge;
  const tooth = paper && !wet ? paperP.tooth * Math.min(1, ts) : 0;
  // Pigment granulates in deep washes; pale tints stay smooth.
  const depth = 1 - (0.299 * r1 + 0.587 * g1 + 0.114 * b1) / 255;
  const gran = P.granulation * ts * paperP.granulation * (0.25 + 0.75 * smoothstep(depth / 0.6));
  const edgeDk = P.edgeDarken * ts;
  // Pigment collects within ~this many px of the edge.
  const blurR = Math.max(3, Math.min(20, 2 + 0.1 * w0));
  const blurred = edgeDk > 0 ? blurMask(cov.data, bw, bh, blurR) : null;
  const sp = spreadA > 0.5 ? spreadTiles() : null;
  const blurWet = wetIn ? blurMask(cov.data, bw, bh, bleed) : null;
  const spw = wetIn ? spreadTiles() : null;
  // A finished watercolor or wet stroke leaves the paper wet for the rest of the step.
  const wetOut = wetMap && n === all.length && (P.blend === "multiply" || stroke.wet) ? new Uint8Array(bw * bh) : null;

  // Impasto: a height field, lit from the upper left.
  const imp = impastoStrength(stroke, P);
  const height = imp > 0.01 ? impastoHeight(cd0, bri, { bx, by, bw, bh }, mid, ox, oy) : null;
  // Dry drawing media: the paper's peaks take the pigment. A soft, wide stroke
  // is a smudge (rubbed in): less tooth.
  // markK: 1 = a drawn mark (hard or thin), 0 = a smudge (soft and wide).
  const markK = smoothstep(stroke.hardness / 0.6 + (1 - clamp01(w0 / 100)));
  const dryTooth = P.dryTooth > 0 ? Math.min(1, P.dryTooth * ts) * (0.12 + 0.88 * markK) : 0;
  // A mark's opacity is how hard it is pressed; a smudge's is how much tone is rubbed in.
  const pressure = 1 - markK * 0.6 * (1 - stroke.opacity);
  const toothT = dryTooth > 0 ? (paper ?? (P.dryToothCoarse ? paperTile("cold") : fineToothTile())) : null;
  // Thin lines are pressed harder per pixel (and their antialiased coverage never reaches 1).
  const thinPress = 0.12 * (1 - clamp01((w0 - 2) / 8));
  const sox = (seed >>> 3) & 511;
  const soy = (seed >>> 13) & 511;

  // Ragged touch-down and lift-off (the lift-off only once the stroke is complete).
  const ends: RaggedEnd[] = [];
  const re0 = raggedEnd(stroke, all[0], -1, P, seed);
  if (re0) ends.push(re0);
  if (n === all.length && all.length > 1) {
    const re1 = raggedEnd(stroke, all[all.length - 1], 1, P, seed);
    if (re1) ends.push(re1);
  }

  const out = lctx.createImageData(bw, bh);
  const d = out.data;
  const cd = cov.data;
  for (let py = 0; py < bh; py++) {
    const gy = by + py;
    const rowF = ((gy + oy) & 255) * 256;
    const rowL = ((gy + oy) & 511) * 512;
    const rowL2 = ((gy + oy + 241) & 511) * 512;
    for (let px = 0; px < bw; px++) {
      const i = (py * bw + px) * 4;
      const gx = bx + px;
      // Mask position: displaced by the wandering edge for watercolor.
      let mx = px + 0.5;
      let my = py + 0.5;
      let c: number;
      if (sp) {
        const k = ((gy + soy) & 511) * 512 + ((gx + sox) & 511);
        // (Value noise clusters around 0.5: stretch it, then clamp.)
        mx += Math.max(-1, Math.min(1, (sp.sx[k] - 0.5) * 5)) * spreadA;
        my += Math.max(-1, Math.min(1, (sp.sy[k] - 0.5) * 5)) * spreadA;
        c = sampleMask(cd, bw, bh, mx, my);
      } else c = cd[i] / 255;
      // Wetness of the paper under this pixel (earlier strokes of this step).
      const wv = wetIn ? smoothstep(wetIn.data[gy * W + gx] / 255 / 0.6) : 0;
      if (c === 0 && wv === 0) continue; // stays transparent
      if (wetEdge > 0) c += wetEdge * (1 - wv) * (smoothstep(c / 0.6) - c);
      const c0 = c;
      for (const re of ends) c *= raggedKeep(re, gx + 0.5, gy + 0.5);
      if (wv > 0) {
        // Wet-in-wet: the paint spreads into the wet paint around it, with a
        // soft, feathery front (a widely blurred, noise-warped mask).
        const k = ((gy + soy + 211) & 511) * 512 + ((gx + sox + 307) & 511);
        const wx = px + 0.5 + Math.max(-1, Math.min(1, (spw!.sx[k] - 0.5) * 4)) * 0.45 * bleed;
        const wy = py + 0.5 + Math.max(-1, Math.min(1, (spw!.sy[k] - 0.5) * 4)) * 0.45 * bleed;
        // Feathery front: the threshold wanders a little at a finer scale.
        const fr = 0.8 + 0.4 * mid[rowF + ((gx + ox + 29) & 255)];
        const cw = smoothstep((sampleGrid(blurWet!, wx, wy) * fr - 0.08) / 0.32);
        c += wv * (cw - c);
      }
      if (c === 0) continue;
      const ba = bri[i + 3] / 255;
      const R = (bri[i] / 255) * ba + NEUTRAL_DENSITY * (1 - ba);
      const G = (bri[i + 1] / 255) * ba;
      const B = (bri[i + 2] / 255) * ba + 0.5 * (1 - ba);

      if (edge > 0 && c < 1) {
        const nz = mid[rowF + ((gx + ox) & 255)];
        c = clamp01(c + edge * (nz - 0.5) * 4 * c * (1 - c));
      }
      let a = c * R;
      // Depth of the paper valley under this pixel (0..1), canvas-fixed.
      const valley = paper ? paper[(gy & 511) * 512 + (gx & 511)] : 0;
      if (grain > 0) {
        // Dry paint sits on the peaks; wet paint pools in the valleys and thins on the peaks.
        const g = paper ? (wet ? 1 - valley : valley) : fine[rowF + ((gx + ox + 97) & 255)];
        // Paper tooth: grain bites deeper where there is little paint.
        a *= 1 - pgrain * g * g * (1.6 - 1.2 * R);
      }
      // A dry brush only touches the paper's peaks.
      if (tooth > 0 && R < 1) a *= 1 - tooth * clamp01((1 - R) * 2.5) * smoothstep((valley - 0.25) / 0.5);
      if (wash > 0) a *= 1 - wash * low[rowL + ((gx + ox) & 511)];
      if (toothT) {
        // Valleys deeper than the pressure reaches stay white (a faint mark = light pressure).
        const tv = toothT[(gy & 511) * 512 + (gx & 511)];
        const reach = 0.1 + thinPress + 1.2 * a * pressure;
        a *= 1 - dryTooth * (1 - smoothstep((reach - tv) / 0.18));
      }

      const m = G * mix2;
      let r = r1 + (r2 - r1) * m;
      let g = g1 + (g2 - g1) * m;
      let b = b1 + (b2 - b1) * m;
      const v = colorVar * (low[rowL2 + ((gx + ox + 173) & 511)] - 0.5) * 2 + bristleVar * (B - 0.5) * 2;
      if (v > 0) {
        r += (255 - r) * v;
        g += (255 - g) * v;
        b += (255 - b) * v;
      } else if (v < 0) {
        // Darken less than we lighten: dark streaks over light colours turn grey.
        const k = 1 + 0.6 * v;
        r *= k;
        g *= k;
        b *= k;
      }
      // Watercolor pigment density (1 = as mixed): more at the drying edge
      // and in the paper valleys, less on the peaks. Density ρ works like ρ
      // layers of the glaze: alpha 1 − (1 − a)^ρ, colour c·(c/255)^(ρ−1).
      // (Grain can push a below 0 on thin, gritty paint; the density table needs 0..1.)
      if (a < 0) a = 0;
      let rho = 1;
      // (No dried rim where the paint bleeds into a wet wash.)
      if (blurred) rho += edgeDk * 3 * (1 - wv) * clamp01(c0 - sampleGrid(blurred, mx, my));
      if (gran > 0) rho += gran * ((paper ? valley : fine[rowF + ((gx + ox + 97) & 255)]) - 0.35) * 1.5;
      if (rho !== 1) {
        // 255·(v/255)^ρ from a table (ρ in steps of 1/RHO_STEPS).
        const row = Math.round((Math.min(RHO_MAX, Math.max(RHO_MIN, rho)) - RHO_MIN) * RHO_STEPS) << 8;
        const T = rhoTable();
        a = 1 - T[row + Math.round((1 - a) * 255)] / 255;
        r = T[row + (r | 0)];
        g = T[row + (g | 0)];
        b = T[row + (b | 0)];
      }
      if (height) {
        const lit = impastoLight(height, bw, bh, px, py, imp);
        if (lit > 0) {
          const k = Math.min(0.55, lit);
          r += (255 - r) * k;
          g += (255 - g) * k;
          b += (255 - b) * k;
        } else if (lit < 0) {
          const k = 1 + Math.max(-0.45, lit);
          r *= k;
          g *= k;
          b *= k;
        }
      }
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = a * 255;
      if (wetOut) wetOut[py * bw + px] = Math.round(smoothstep(c / 0.4) * 255);
    }
  }
  lctx.putImageData(out, 0, 0); // replaces the mask pixels
  return { layer, bx, by, bw, bh, pad, wet: wetOut, pixels: d };
}
