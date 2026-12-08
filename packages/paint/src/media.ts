/**
 * Paint media: presets that set all effect parameters of the brush engine.
 * The model (and personas) only pick a `medium` plus a few knobs (`load`,
 * `texture`, `color2`); the tuning lives here.
 */

export const MEDIA = ["digital", "oil", "dry", "watercolor", "ink", "pastel", "charcoal", "pencil"] as const;
export type Medium = (typeof MEDIA)[number];

export interface MediumParams {
  /** One line for prompts and UI. */
  description: string;
  /** Default `load` (paint on the brush, 0..1). 1 = never runs dry. */
  load: number;
  /** Default `texture` (0..1). Effect strengths below are for texture 0.5 and scale linearly (×2 at 1, none at 0). */
  texture: number;

  // --- bristles (streaks along the stroke) ---
  /** Number of bristles across a 30 px brush; grows with sqrt(width). */
  bristles: number;
  /** How much paint is missing between bristles (alpha), 0..1. */
  bristleContrast: number;
  /** Lightness difference between bristles (colour streaks), 0..1. */
  bristleColorVar: number;

  // --- shape of the mark ---
  /** Low-frequency sideways wobble of the path, fraction of the width. */
  jitterPos: number;
  /** Low-frequency width wobble, fraction of the width. */
  jitterWidth: number;
  /** Fraction of the path over which the brush is pressed down / lifted off. */
  pressureIn: number;
  pressureOut: number;
  /** Width factor at touch-down / lift-off (1 = no taper). */
  pressureInMin: number;
  pressureOutMin: number;
  /** Extra width of the paint blob at touch-down (fraction of the width). */
  blob: number;
  /**
   * Ragged ends: the deepest a bristle row stops short of the tip outline,
   * as a fraction of the width, where the brush touches down / lifts off.
   */
  raggedStart: number;
  raggedEnd: number;

  // --- paint amount ---
  /** How dry the brush gets at the end of a stroke with load 0 (0..1). */
  dryOut: number;

  // --- per-pixel ---
  /** Noise on the soft parts of the edge (ragged edges), 0..1. */
  edgeNoise: number;
  /** Fine paper grain that takes paint away, 0..1. */
  grain: number;
  /** Large, uneven blotches of pigment density (washes), 0..1. */
  wash: number;
  /** Low-frequency lightness variation of the colour, 0..1. */
  colorVar: number;

  // --- watercolor ---
  /**
   * How the stroke goes onto the canvas: "source-over" = opaque body colour;
   * "multiply" = a transparent glaze that darkens what is under it (overlaps
   * get darker; only near-white paint still covers, like Chinese white).
   */
  blend: "source-over" | "multiply";
  /** Pigment collecting at the edge of a wash as it dries (darker rim), 0..1. */
  edgeDarken: number;
  /** Pigment settling in the valleys of the paper, 0..1. */
  granulation: number;
  /** Irregular spread of the wet edge: how far the outline wanders, fraction of the width. */
  spread: number;
  /** Firms up soft edges (a wash keeps a visible, if soft, boundary), 0..1. */
  wetEdge: number;

  // --- body paint ---
  /**
   * Impasto: thick paint catches the light (lit and shaded edges, bristle
   * ridges, lumps), 0..1. Lit from the upper left.
   */
  impasto: number;

  // --- dry drawing media ---
  /**
   * Pigment catches only on the peaks of the paper (charcoal, graphite):
   * where the stroke is light (soft edge, low opacity of the mark) the
   * valleys stay white, so tone breaks into speckles of paper; full pressure
   * fills nearly all of it. 0..1. Soft, wide strokes (smudges) show less.
   */
  dryTooth: number;
  /** Dry tooth on smooth paper: coarse (a cold-pressed tooth, for charcoal) or fine (a pixel or two, for pencil). */
  dryToothCoarse: boolean;
}

const NONE: Omit<MediumParams, "description"> = {
  load: 1,
  texture: 0.5,
  bristles: 0,
  bristleContrast: 0,
  bristleColorVar: 0,
  jitterPos: 0,
  jitterWidth: 0,
  pressureIn: 0,
  pressureOut: 0,
  pressureInMin: 1,
  pressureOutMin: 1,
  blob: 0,
  raggedStart: 0,
  raggedEnd: 0,
  dryOut: 0,
  edgeNoise: 0,
  grain: 0,
  wash: 0,
  colorVar: 0,
  blend: "source-over",
  edgeDarken: 0,
  granulation: 0,
  spread: 0,
  wetEdge: 0,
  impasto: 0,
  dryTooth: 0,
  dryToothCoarse: false,
};

export const MEDIUM_PARAMS: Record<Medium, MediumParams> = {
  digital: {
    ...NONE,
    description: "flat colour, perfectly smooth edges (no effects)",
  },
  oil: {
    ...NONE,
    raggedStart: 0.22,
    raggedEnd: 0.35,
    description: "thick body paint: bristle streaks and ridges that catch the light, a paint blob where the brush touches down, slight colour variation, runs a little dry at the end",
    load: 0.8,
    bristles: 22,
    bristleContrast: 0.22,
    bristleColorVar: 0.14,
    jitterPos: 0.025,
    jitterWidth: 0.05,
    pressureIn: 0.04,
    pressureOut: 0.12,
    pressureInMin: 0.92,
    pressureOutMin: 0.65,
    blob: 0.08,
    dryOut: 0.55,
    edgeNoise: 0.35,
    grain: 0.05,
    wash: 0,
    colorVar: 0.06,
    impasto: 0.5,
  },
  dry: {
    ...NONE,
    raggedStart: 0.3,
    raggedEnd: 0.5,
    description: "dry brush / crayon, broken, scratchy streaks with paper showing through",
    load: 0.55,
    bristles: 26,
    bristleContrast: 0.45,
    bristleColorVar: 0.06,
    jitterPos: 0.03,
    jitterWidth: 0.08,
    pressureIn: 0.05,
    pressureOut: 0.1,
    pressureInMin: 0.85,
    pressureOutMin: 0.7,
    dryOut: 0.65,
    edgeNoise: 0.6,
    grain: 0.3,
    colorVar: 0.04,
    impasto: 0.2,
  },
  watercolor: {
    ...NONE,
    raggedStart: 0.1,
    raggedEnd: 0.14,
    description: "transparent glazes that darken where they overlap (light paint cannot cover dark), uneven granulating pigment, irregular edges that dry darker, no bristle marks",
    load: 1,
    bristles: 14,
    bristleContrast: 0.08,
    bristleColorVar: 0.03,
    jitterPos: 0.035,
    jitterWidth: 0.1,
    pressureIn: 0.03,
    pressureOut: 0.05,
    pressureInMin: 0.9,
    pressureOutMin: 0.85,
    edgeNoise: 0.08,
    grain: 0.12,
    wash: 0.32,
    colorVar: 0.07,
    blend: "multiply",
    edgeDarken: 0.5,
    granulation: 0.14,
    spread: 0.06,
    wetEdge: 0.5,
  },
  ink: {
    ...NONE,
    raggedStart: 0.1,
    raggedEnd: 0.3,
    description: "pressed-in start, tapering lift-off, dry-brush streaks in the tail",
    load: 0.8,
    bristles: 20,
    bristleContrast: 0.14,
    bristleColorVar: 0.02,
    jitterPos: 0.02,
    jitterWidth: 0.06,
    pressureIn: 0.1,
    pressureOut: 0.2,
    pressureInMin: 0.55,
    pressureOutMin: 0.35,
    blob: 0.05,
    dryOut: 0.8,
    edgeNoise: 0.3,
    grain: 0.04,
    colorVar: 0.02,
  },
  pastel: {
    ...NONE,
    raggedStart: 0.22,
    raggedEnd: 0.28,
    description: "soft pastel / chalk, grainy paper tooth breaks up the colour, soft powdery edges",
    load: 1,
    bristles: 30,
    bristleContrast: 0.08,
    bristleColorVar: 0.03,
    jitterPos: 0.02,
    jitterWidth: 0.05,
    pressureIn: 0.04,
    pressureOut: 0.06,
    pressureInMin: 0.9,
    pressureOutMin: 0.85,
    edgeNoise: 0.65,
    grain: 0.55,
    colorVar: 0.04,
  },
  charcoal: {
    ...NONE,
    raggedStart: 0.25,
    raggedEnd: 0.35,
    description: "charcoal stick: deep, velvety blacks, the paper tooth shows through as speckles, dusty soft edges, smudges into soft tones when wide and soft",
    load: 1,
    bristles: 34,
    bristleContrast: 0.07,
    bristleColorVar: 0.04,
    jitterPos: 0.02,
    jitterWidth: 0.06,
    pressureIn: 0.06,
    pressureOut: 0.1,
    pressureInMin: 0.8,
    pressureOutMin: 0.7,
    edgeNoise: 0.75,
    grain: 0.15,
    dryTooth: 0.8,
    dryToothCoarse: true,
    wash: 0.12,
    colorVar: 0.03,
  },
  pencil: {
    ...NONE,
    raggedStart: 0.15,
    raggedEnd: 0.25,
    description: "graphite or coloured pencil: thin, grainy lines that taper and lighten at the ends; tone is built up by hatching and layering, never in flat fills",
    load: 1,
    bristles: 40,
    bristleContrast: 0.12,
    bristleColorVar: 0.05,
    jitterPos: 0.01,
    jitterWidth: 0.04,
    pressureIn: 0.12,
    pressureOut: 0.2,
    pressureInMin: 0.5,
    pressureOutMin: 0.35,
    edgeNoise: 0.4,
    grain: 0.2,
    dryTooth: 0.7,
    colorVar: 0.02,
  },
};

/** Texture strength multiplier for the effect strengths above: 1 at texture 0.5, 2 at 1, 0 at 0. */
export const textureScale = (texture: number) => 2 * Math.min(1, Math.max(0, texture));

export const DEFAULT_MEDIUM: Medium = "digital";

export function isMedium(v: unknown): v is Medium {
  return typeof v === "string" && (MEDIA as readonly string[]).includes(v);
}
