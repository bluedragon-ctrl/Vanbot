import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  countMasterStroke,
  createBrushRenderer,
  expandMasterStroke,
  masterSteps,
  fillBackground,
  findStyle,
  isMedium,
  isPaper,
  paintingMaterials,
  sanitizeStroke,
  type CanvasFactory,
  type Context2DLike,
  type Medium,
  type Paper,
  type Master,
  type SanitizedStroke,
  type StylePersona,
} from "@vanbot/shared";
import type { ServerConfig } from "../config.js";

const factory = ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory;

/** One `paint` call: its plan and the strokes that survived sanitizing. */
export interface PaintCall {
  plan?: string;
  strokes: SanitizedStroke[];
  /** Index into the picture's instructions of the one this call worked on (-1 = none). */
  instruction: number;
}

/** What the live view and the tools need to know about the picture. */
export interface StudioInfo {
  width: number;
  height: number;
  background: string;
  style: string;
  styleName: string;
  /** The picture is painted by a master (one subject per sheet). */
  master?: boolean;
  medium: Medium;
  paper?: Paper;
  /** All instructions of this picture, oldest first; the last is current. */
  instructions: string[];
  step: number;
  /** Most steps an instruction gets. */
  maxSteps: number;
  /** The current instruction is finished: VanBot waits for the next one. */
  finished: boolean;
  /** When the picture last changed (ms since the epoch): new picture, instruction, paint call. */
  since: number;
  calls: number;
  strokes: number;
}

/** Listener for picture changes (the live view). */
export type StudioEvent =
  | { type: "reset"; info: StudioInfo; calls: PaintCall[] }
  | { type: "call"; info: StudioInfo; call: PaintCall }
  | { type: "info"; info: StudioInfo };

/**
 * The picture the MCP tools work on: materials, instructions, the paint calls
 * so far and a Node canvas rendered with the real brush engine. One per MCP
 * server process; not tied to any conversation.
 */
export class Studio {
  readonly width: number;
  readonly height: number;
  /** Paper colour: the master's, else BACKGROUND_COLOR. */
  background: string;
  private readonly canvas: Canvas;
  private readonly ctx: SKRSContext2D;
  private readonly renderer = createBrushRenderer(factory);
  private readonly listeners = new Set<(e: StudioEvent) => void>();

  style: StylePersona;
  /** The master painting this picture, if any (then style, medium and paper do not apply). */
  master?: Master;
  /** Medium the person chose; undefined = the artist's own. */
  chosenMedium?: Medium;
  /** Paper the person chose; undefined = PAPER_TEXTURE, else the artist's. */
  chosenPaper?: Paper;
  calls: PaintCall[] = [];
  /** Instructions of this picture, oldest first; the last one is current. */
  instructions: string[] = [];
  /** The current instruction is finished (its last paint call said so). */
  finished = false;
  /** When the picture last changed, for the live view's "waiting for" timer. */
  private since = Date.now();

  constructor(private readonly c: ServerConfig) {
    this.width = c.CANVAS_WIDTH;
    this.height = c.CANVAS_HEIGHT;
    this.background = c.BACKGROUND_COLOR.toLowerCase();
    this.canvas = createCanvas(this.width, this.height);
    this.ctx = this.canvas.getContext("2d");
    this.style = findStyle(c.DEFAULT_STYLE)!;
    this.redraw();
  }

  on(listener: (e: StudioEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: StudioEvent) {
    for (const l of this.listeners) l(e);
  }

  get materials() {
    return paintingMaterials(this.style, this.chosenMedium);
  }

  /** Paper for strokes that set none: chosen → PAPER_TEXTURE → the artist's. */
  get paper(): Paper | undefined {
    if (this.master) return this.master.paper;
    return this.chosenPaper ?? this.c.PAPER_TEXTURE ?? this.materials.paper;
  }

  get instruction(): string | undefined {
    return this.instructions[this.instructions.length - 1];
  }

  /** The paint calls made for the current instruction. */
  private get instructionCalls(): PaintCall[] {
    const i = this.instructions.length - 1;
    return i < 0 ? [] : this.calls.filter((k) => k.instruction === i);
  }

  /** The step the next paint call makes (1-based); 0 = no instruction yet. */
  get step(): number {
    return this.instructions.length === 0 ? 0 : this.instructionCalls.length + 1;
  }

  /** Strokes painted for the current instruction so far. */
  get instructionStrokes(): number {
    return this.instructionCalls.reduce((a, k) => a + k.strokes.length, 0);
  }

  info(): StudioInfo {
    return {
      width: this.width,
      height: this.height,
      background: this.background,
      style: this.master?.id ?? this.style.id,
      styleName: this.master?.name ?? this.style.name,
      ...(this.master ? { master: true } : {}),
      medium: this.master?.medium ?? this.materials.medium,
      paper: this.paper,
      instructions: [...this.instructions],
      step: this.step,
      maxSteps: this.maxSteps,
      finished: this.finished,
      since: this.since,
      calls: this.calls.length,
      strokes: this.calls.reduce((a, k) => a + k.strokes.length, 0),
    };
  }

  /** Most steps an instruction (or a master's sheet) gets. */
  get maxSteps(): number {
    return this.master ? masterSteps(this.master, this.c.MAX_STEPS_PER_INSTRUCTION) : this.c.MAX_STEPS_PER_INSTRUCTION;
  }

  /** Most strokes one paint call keeps. */
  get maxStrokes(): number {
    return this.master ? Math.min(this.master.maxStrokesPerStep, this.c.MAX_STROKES_PER_STEP) : this.c.MAX_STROKES_PER_STEP;
  }

  /** Start a new, empty picture with these materials, or a new sheet for a master. */
  newPicture(painter: StylePersona | Master, medium?: string, paper?: string) {
    if ("brushes" in painter) {
      this.master = painter;
      this.chosenMedium = undefined;
      this.chosenPaper = undefined;
      this.background = painter.background;
    } else {
      this.master = undefined;
      this.style = painter;
      this.chosenMedium = isMedium(medium) ? medium : undefined;
      this.chosenPaper = isPaper(paper) ? paper : undefined;
      this.background = this.c.BACKGROUND_COLOR.toLowerCase();
    }
    this.calls = [];
    this.instructions = [];
    this.finished = false;
    this.since = Date.now();
    this.redraw();
    this.emit({ type: "reset", info: this.info(), calls: [] });
  }

  /** Start working on a new instruction for the current picture. */
  beginInstruction(instruction: string) {
    this.instructions.push(instruction);
    this.finished = false;
    this.since = Date.now();
    this.emit({ type: "info", info: this.info() });
  }

  /**
   * Sanitize and paint one call's strokes, the way the API server resolves
   * effect defaults: stroke field → chosen medium → call medium → artist's.
   */
  paint(input: { plan?: unknown; medium?: unknown; strokes?: unknown }): { call: PaintCall; painted: number; dropped: number; truncated: number; warnings: string[] } {
    const callMedium = typeof input.medium === "string" ? input.medium.trim().toLowerCase() : undefined;
    const m = this.materials;
    const master = this.master;
    const options = {
      canvasWidth: this.width,
      canvasHeight: this.height,
      background: this.background,
      defaults: master
        ? { medium: master.medium, paper: master.paper }
        : {
            medium: this.chosenMedium ?? (isMedium(callMedium) ? callMedium : m.medium),
            texture: m.texture,
            paper: this.paper,
          },
    };
    const raw = Array.isArray(input.strokes) ? input.strokes : [];
    const strokes: SanitizedStroke[] = [];
    let dropped = 0;
    let truncated = 0;
    const warnings: string[] = [];
    const brushCounts = new Map<string, number>();
    let kept = 0;
    for (const [i, r] of raw.entries()) {
      const warn = (m: string) => warnings.push(`stroke ${i + 1}: ${m}`);
      // A master's stroke is expanded from its brush and tone first (a seal into several).
      const plain = master ? expandMasterStroke(master, r, warn, brushCounts) : [r];
      const s = plain.flatMap((p) => sanitizeStroke(p, options, warn) ?? []);
      if (s.length === 0) dropped++;
      else if (kept >= this.maxStrokes) truncated++;
      else {
        kept++;
        // Only a painted stroke uses up its brush's per-call allowance.
        if (master) countMasterStroke(master, r, brushCounts);
        strokes.push(...s);
      }
    }
    const plan = typeof input.plan === "string" && input.plan.trim() ? input.plan.trim() : undefined;
    const call: PaintCall = { plan, strokes, instruction: this.instructions.length - 1 };
    this.calls.push(call);
    this.since = Date.now();
    // Each call is one step: paint from earlier calls has dried.
    this.renderer.dry();
    this.renderer.renderStrokes(this.ctx as unknown as Context2DLike, strokes);
    this.emit({ type: "call", info: this.info(), call });
    if (truncated) warnings.push(`${truncated} stroke${truncated > 1 ? "s" : ""} past the limit of ${this.maxStrokes} per call ignored`);
    // `painted` counts the strokes as written: a master's seal is one, though it paints several.
    return { call, painted: kept, dropped, truncated, warnings };
  }

  /** Mark the current instruction finished (after its last paint call). */
  finishInstruction() {
    this.finished = true;
    this.emit({ type: "info", info: this.info() });
  }

  /** Remove the last paint call. Returns false if there is none. */
  undo(): boolean {
    if (!this.calls.pop()) return false;
    this.finished = false;
    this.since = Date.now();
    this.redraw();
    this.emit({ type: "reset", info: this.info(), calls: this.calls });
    return true;
  }

  /** Repaint the whole canvas from the calls (after undo or a new picture). */
  private redraw() {
    const ctx = this.ctx as unknown as Context2DLike;
    this.renderer.dry();
    fillBackground(ctx, this.background);
    for (const call of this.calls) {
      this.renderer.dry();
      this.renderer.renderStrokes(ctx, call.strokes);
    }
  }

  /** The canvas as PNG, optionally with the labelled grid Claude sees. */
  png(withGrid: boolean): Buffer {
    if (!withGrid) return this.canvas.toBuffer("image/png");
    const copy = createCanvas(this.width, this.height);
    const g = copy.getContext("2d");
    g.drawImage(this.canvas, 0, 0);
    drawGrid(g, this.width, this.height);
    return copy.toBuffer("image/png");
  }
}

/** The faint labelled 100 px grid; same look as the browser client's drawGridOverlay. */
export function drawGrid(ctx: SKRSContext2D, width: number, height: number, step = 100) {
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
