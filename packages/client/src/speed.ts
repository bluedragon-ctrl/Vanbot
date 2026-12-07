/**
 * Draw speed presets: how strokes are animated on the canvas.
 *
 * At the slower speeds each stroke is drawn gradually along its path, like a
 * brush moving across the canvas, and there is a pause between strokes.
 * "Step by step" draws a stroke each time the user presses Next.
 */
export interface DrawSpeed {
  id: string;
  name: string;
  /**
   * Brush travel speed in px per ms while drawing one stroke.
   * 0 = the stroke appears at once.
   */
  pxPerMs: number;
  /** Shortest and longest time for drawing one stroke (ms). */
  minStrokeMs: number;
  maxStrokeMs: number;
  /** Pause after each stroke (ms). `null` = use the server's ANIMATION_MS_PER_STROKE. */
  pauseMs: number | null;
  /** Wait for the Next button before each stroke. */
  manual?: boolean;
}

export const DRAW_SPEEDS: DrawSpeed[] = [
  { id: "instant", name: "Instant", pxPerMs: 0, minStrokeMs: 0, maxStrokeMs: 0, pauseMs: 0 },
  { id: "fast", name: "Fast", pxPerMs: 0, minStrokeMs: 0, maxStrokeMs: 0, pauseMs: null },
  { id: "normal", name: "Normal", pxPerMs: 3, minStrokeMs: 60, maxStrokeMs: 350, pauseMs: 40 },
  { id: "slow", name: "Slow", pxPerMs: 1, minStrokeMs: 200, maxStrokeMs: 1200, pauseMs: 250 },
  { id: "very-slow", name: "Very slow", pxPerMs: 0.35, minStrokeMs: 500, maxStrokeMs: 3000, pauseMs: 700 },
  { id: "step", name: "Step by step", pxPerMs: 1, minStrokeMs: 200, maxStrokeMs: 1200, pauseMs: 0, manual: true },
];

export const DEFAULT_DRAW_SPEED = "fast";

export function findDrawSpeed(id: string | null | undefined): DrawSpeed | undefined {
  return DRAW_SPEEDS.find((s) => s.id === id);
}

/** How long drawing a stroke of the given path length takes at this speed (ms). */
export function strokeDuration(speed: DrawSpeed, length: number): number {
  if (speed.pxPerMs <= 0 || length < 1) return 0; // dots appear at once
  return Math.min(speed.maxStrokeMs, Math.max(speed.minStrokeMs, length / speed.pxPerMs));
}
