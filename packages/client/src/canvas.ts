import type { CanvasFactory, CanvasLike } from "@vanbot/shared";

/** Off-screen canvases for the brush engine. */
export const browserCanvasFactory: CanvasFactory = (width, height) => {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  // The engine reads its layers back with getImageData every stroke (and every
  // animation frame): keep them CPU-backed instead of paying for GPU readbacks.
  // Later getContext("2d") calls return this same context.
  c.getContext("2d", { willReadFrequently: true });
  return c as unknown as CanvasLike;
};

export function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas not supported");
  return ctx;
}

/**
 * Draw a faint labelled grid every `step` px. Only ever used on an off-screen
 * copy that is sent to Claude, never on the visible canvas.
 */
export function drawGridOverlay(ctx: CanvasRenderingContext2D, width: number, height: number, step = 100): void {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(128, 128, 128, 0.35)";
  ctx.beginPath();
  for (let x = step; x < width; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
  }
  for (let y = step; y < height; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
  }
  ctx.stroke();
  ctx.font = "11px sans-serif";
  ctx.textBaseline = "top";
  const label = (text: string, x: number, y: number) => {
    // Light halo so labels stay readable on any background.
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = "rgba(90,90,90,0.75)";
    ctx.fillText(text, x, y);
  };
  for (let x = step; x < width; x += step) label(String(x), x + 3, 3);
  for (let y = step; y < height; y += step) label(String(y), 3, y + 3);
  ctx.restore();
}

/** Export a canvas as base64 PNG (without the data: URL prefix). */
export function canvasToBase64Png(source: HTMLCanvasElement, withGrid: boolean): string {
  let canvas = source;
  if (withGrid) {
    canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = get2d(canvas);
    ctx.drawImage(source, 0, 0);
    drawGridOverlay(ctx, canvas.width, canvas.height);
  }
  const url = canvas.toDataURL("image/png");
  return url.slice(url.indexOf(",") + 1);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
