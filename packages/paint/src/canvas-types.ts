/**
 * Minimal structural types for the 2D canvas API used by the brush engine.
 * They are satisfied by the browser's CanvasRenderingContext2D /
 * HTMLCanvasElement / OffscreenCanvas as well as by server-side canvas
 * libraries such as @napi-rs/canvas and skia-canvas. This package must not
 * use DOM globals, so everything comes in through these interfaces.
 */

export interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface Context2DLike {
  readonly canvas: { width: number; height: number };
  globalAlpha: number;
  globalCompositeOperation: string;
  fillStyle: unknown;
  imageSmoothingEnabled: boolean;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  // `any` here keeps the interface assignable from the various canvas
  // implementations, whose drawImage overloads use their own image types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage(image: any, dx: number, dy: number, dw: number, dh: number): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage(image: any, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  createImageData(w: number, h: number): ImageDataLike;
  getImageData(x: number, y: number, w: number, h: number): ImageDataLike;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  putImageData(data: any, dx: number, dy: number): void;
}

export interface CanvasLike {
  width: number;
  height: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getContext(type: "2d", ...args: any[]): Context2DLike | null;
}

/** Creates a new off-screen canvas of the given size. */
export type CanvasFactory = (width: number, height: number) => CanvasLike;
