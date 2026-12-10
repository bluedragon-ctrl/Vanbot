import Anthropic from "@anthropic-ai/sdk";
import {
  countMasterStroke,
  expandMasterStroke,
  findMaster,
  findStyle,
  isMedium,
  isPaper,
  JsonObjectScanner,
  expandCompactStroke,
  masterSteps,
  paintingMaterials,
  sanitizeStroke,
  type PaintStreamItem,
  type PaintUsage,
  type SanitizedStroke,
  type StepTurn,
  type Master,
} from "@vanbot/shared";
import type { ServerConfig } from "./config.js";
import { buildPaintTool, PAINT_TOOL_NAME } from "./paint-tool.js";
import { buildMasterDraftText, buildMasterPaintTool, buildMasterStepText, buildMasterSystemPrompt, masterStrokesPerStep, masterVoice } from "./master-prompt.js";
import {
  buildAfterDraftText,
  buildDraftText,
  buildHistoryText,
  buildInstructionText,
  buildPaintingPrompt,
  buildSystemPrompt,
  minSteps,
} from "./prompt.js";
import { createRunLog, newRunId, type RunLog } from "./runlog.js";

/**
 * How to ask a given model for "thinking off / on" and whether it accepts a
 * forced tool call. Verified against the Anthropic docs for the current
 * models (December 2026):
 * - `budget_tokens` (manual extended thinking) is rejected by every current
 *   model; only pre-4.6 models (e.g. claude-haiku-4-5) still take it. Current
 *   models use adaptive thinking, so THINKING_BUDGET > 0 means "adaptive".
 * - Haiku 5.5 / Opus 5 / Sonnet 5 / Opus 4.x accept `thinking: disabled`.
 *   Sonnet 5.5 rejects it and uses `between_tools` instead. Opus 5.5 and the
 *   Fable / Mythos models cannot turn thinking off (we omit `thinking`).
 * - Opus 5.5, Sonnet 5.5, Fable 5.1+/Mythos 5.1+ reject forced tool_choice.
 * - Effort (`output_config.effort`, EFFORT): Haiku 4.5, Sonnet 4.5 and older
 *   reject it; Opus 4.5 takes low..high, Opus/Sonnet 4.6 low..high and max.
 *   Haiku 5.5, Opus 5 and Sonnet 5.5 turn thinking off only at effort high
 *   or below, so xhigh/max with THINKING_BUDGET=0 is lowered to high.
 */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelPolicy {
  thinking: Anthropic.ThinkingConfigParam | undefined;
  /** Force the paint tool via tool_choice (else `auto` + prompt instruction). */
  forceTool: boolean;
  /** Effort to send; undefined = omit (the model's default). */
  effort?: Effort;
  /** Why the configured effort was changed or dropped. */
  effortNote?: string;
}

const LEGACY_BUDGET_MODELS = /^claude-(haiku-4-5|sonnet-4-5|opus-4-5|opus-4-1|opus-4-0|sonnet-4-0|opus-4|sonnet-4|3)/;
const NO_FORCED_TOOL = /^claude-(opus-5-5|sonnet-5-5|fable-5-[1-9]|mythos-5-[1-9])/;
const CANNOT_DISABLE_THINKING = /^claude-(opus-5-5|fable|mythos)/;
const BETWEEN_TOOLS_ONLY = /^claude-sonnet-5-5/;
const NO_EFFORT = /^claude-(haiku-4-5|sonnet-4-5|opus-4-1|opus-4-2|sonnet-4-2|3)/;
const EFFORT_UP_TO_HIGH = /^claude-opus-4-5/;
const NO_XHIGH = /^claude-(opus-4-6|sonnet-4-6)/;
const THINKING_OFF_UP_TO_HIGH = /^claude-(haiku-5-5|opus-5$|sonnet-5-5)/;

export function modelPolicy(model: string, thinkingBudget: number, maxTokens: number, effort?: Effort): ModelPolicy {
  const policy = thinkingPolicy(model, thinkingBudget, maxTokens);
  if (!effort) return policy;
  if (NO_EFFORT.test(model)) return { ...policy, effortNote: `${model} does not take effort; EFFORT=${effort} ignored` };
  const off = policy.thinking?.type === "disabled" || policy.thinking?.type === "between_tools";
  const tooHigh = effort === "xhigh" || effort === "max";
  if (tooHigh && EFFORT_UP_TO_HIGH.test(model)) return { ...policy, effort: "high", effortNote: `${model} takes effort up to high; EFFORT=${effort} sent as high` };
  if (effort === "xhigh" && NO_XHIGH.test(model)) return { ...policy, effort: "high", effortNote: `${model} has no xhigh; sent as high` };
  if (tooHigh && off && THINKING_OFF_UP_TO_HIGH.test(model)) {
    return { ...policy, effort: "high", effortNote: `thinking off needs effort high or below on ${model}; EFFORT=${effort} sent as high (set THINKING_BUDGET>0 for ${effort})` };
  }
  return { ...policy, effort };
}

function thinkingPolicy(model: string, thinkingBudget: number, maxTokens: number): ModelPolicy {
  if (thinkingBudget > 0) {
    if (LEGACY_BUDGET_MODELS.test(model)) {
      // budget_tokens must be >= 1024 and < max_tokens.
      const budget = Math.max(1024, Math.min(thinkingBudget, maxTokens - 1024));
      return { thinking: { type: "enabled", budget_tokens: budget }, forceTool: false };
    }
    return { thinking: { type: "adaptive" }, forceTool: false };
  }
  const forceTool = !NO_FORCED_TOOL.test(model);
  if (CANNOT_DISABLE_THINKING.test(model)) return { thinking: undefined, forceTool };
  if (BETWEEN_TOOLS_ONLY.test(model)) return { thinking: { type: "between_tools" }, forceTool };
  return { thinking: { type: "disabled" }, forceTool };
}

export interface PaintArgs {
  instruction: string;
  previousInstructions: string[];
  imageBase64: string;
  step: number;
  totalStrokesSoFar: number;
  /** The earlier steps of this instruction's conversation, oldest first. */
  transcript?: StepTurn[];
  /** Style persona or master id; unknown or missing ids use DEFAULT_STYLE. */
  style?: string;
  /** Medium the person chose; replaces the style's default (and the model's call-level medium). */
  medium?: string;
  /** Paper the person chose; replaces PAPER_TEXTURE and the style's default. */
  paper?: string;
  /** Run log: this instruction's run (the same for all its steps); missing = a run of its own. */
  runId?: string;
  /** Run log: the picture the run paints on. */
  pictureId?: string;
  /** Paint the draft (study) before step 1 instead of a step (DRAFT_STEP). */
  draft?: boolean;
}

/** What one step leaves for the run log, filled in while it runs. */
interface StepRecord {
  /** 0 = the draft (study) before step 1. */
  step?: number;
  /** The draft call (DRAFT_STEP): its strokes went onto a scratch canvas. */
  draft?: boolean;
  /** The run header's fields (written with the run's first logged step). */
  header?: Record<string, unknown>;
  /** The text blocks of the last user message: the step's own prompt. */
  userText?: string[];
  plan?: string;
  /** A master's remark for the person (MASTER_VOICE=remark). */
  remark?: string;
  strokes: SanitizedStroke[];
  dropped?: number;
  truncated?: number;
  warnings?: string[];
  stopReason?: string | null;
  refusal?: string;
  usage?: { input: number; cacheRead: number; cacheWrite: number; output: number };
  done?: boolean;
  cutOff?: boolean;
  /** Claude's reply content, verbatim (thinking and the raw tool input included). */
  assistant?: unknown;
  /** The stream broke after strokes were painted. */
  endedEarly?: string;
}

/** The text of a user message's text blocks, tool results included. */
function userTexts(message: Anthropic.MessageParam): string[] {
  const out: string[] = [];
  const walk = (blocks: unknown) => {
    if (typeof blocks === "string") out.push(blocks);
    else if (Array.isArray(blocks)) {
      for (const b of blocks as { type?: string; text?: string; content?: unknown }[]) {
        if (b.type === "text" && typeof b.text === "string") out.push(b.text);
        else if (b.type === "tool_result") walk(b.content);
      }
    }
  };
  walk(message.content);
  return out;
}

/** What a step returns after its strokes (`paint()` yields those one by one). */
export interface PaintResult {
  done: boolean;
  usage: PaintUsage;
  /** Claude's reply for the client's transcript; missing = start a fresh conversation next step. */
  turn?: { assistant: Record<string, unknown>[]; cutOff: boolean; warnings?: string[] };
  strokes: number;
}

export class PaintError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Content block types the client may send back as Claude's earlier replies. */
const REPLAYABLE_BLOCKS = new Set(["text", "thinking", "redacted_thinking", "tool_use"]);

/** The id of the `paint` call in an earlier reply, after checking the reply's blocks. */
function paintCallId(assistant: Record<string, unknown>[]): string {
  let id: string | undefined;
  for (const block of assistant) {
    if (typeof block.type !== "string" || !REPLAYABLE_BLOCKS.has(block.type)) {
      throw new PaintError(`Invalid request: transcript contains a "${String(block.type)}" block`, 400);
    }
    if (block.type === "tool_use") {
      if (block.name !== PAINT_TOOL_NAME || typeof block.id !== "string" || id !== undefined) {
        throw new PaintError("Invalid request: transcript replies must contain exactly one paint call", 400);
      }
      id = block.id;
    }
  }
  if (id === undefined) throw new PaintError("Invalid request: transcript reply without a paint call", 400);
  return id;
}

const pngBlock = (data: string): Anthropic.ImageBlockParam => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: data.replace(/^data:image\/png;base64,/, "") },
});

/**
 * The conversation for one step. The first user message holds the previous
 * instructions, the canvas and the instruction; each earlier step adds
 * Claude's reply and a tool result with the next canvas and the step text.
 * With DRAFT_STEP the first turn may be the draft (study): its tool result
 * shows the scratch canvas with the draft and then step 1's text, and the
 * draft call itself (`args.draft`) gets the draft text instead of step 1's.
 * Earlier turns are rebuilt byte for byte the same in every request, so the
 * conversation only grows (prompt caching, preserved thinking).
 */
export function buildMessages(args: PaintArgs, c: ServerConfig, master?: Master): Anthropic.MessageParam[] {
  const turns = args.transcript ?? [];
  const hasDraft = turns[0]?.draft === true;
  if (turns.some((t, i) => t.draft && i > 0)) throw new PaintError("Invalid request: only the first transcript turn may be the draft", 400);
  if (args.draft || hasDraft) {
    if (!c.DRAFT_STEP) throw new PaintError("Invalid request: the draft step is off (DRAFT_STEP)", 400);
    if (args.draft && (turns.length > 0 || args.step !== 1)) throw new PaintError("Invalid request: the draft comes before step 1, with an empty transcript", 400);
    if (hasDraft && !turns[0].draftImage) throw new PaintError("Invalid request: the draft turn has no draftImage", 400);
  }
  const stepTurns = turns.filter((t) => !t.draft);
  const step = Math.min(args.step, master ? masterSteps(master, c.MAX_STEPS_PER_INSTRUCTION) : c.MAX_STEPS_PER_INSTRUCTION);
  const firstStep = step - stepTurns.length;
  if (firstStep < 1) throw new PaintError("Invalid request: the transcript is longer than the steps so far", 400);
  if (hasDraft && firstStep !== 1) throw new PaintError("Invalid request: the draft turn must be followed by step 1", 400);
  const images = [...turns.map((t) => t.image), args.imageBase64];
  let total = Math.max(0, args.totalStrokesSoFar - stepTurns.reduce((a, t) => a + t.strokes, 0));
  const text = (k: number, afterOwnCall: boolean, cutOff?: boolean, warnings?: string[], afterDraft?: boolean) =>
    master
      ? buildMasterStepText(master, { subject: args.instruction, step: k, maxSteps: c.MAX_STEPS_PER_INSTRUCTION, totalStrokesSoFar: total, planField: c.PLAN_FIELD, voice: c.MASTER_VOICE, afterOwnCall, cutOff, warnings, afterDraft })
      : buildInstructionText({
      instruction: args.instruction,
      step: k,
      maxSteps: c.MAX_STEPS_PER_INSTRUCTION,
      minSteps: minSteps(c),
      totalStrokesSoFar: total,
      planField: c.PLAN_FIELD,
      phases: c.STEP_PHASES,
      afterOwnCall,
      cutOff,
      warnings,
      afterDraft,
    });

  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        // A master paints one subject per sheet: there are no earlier instructions.
        ...(master ? [] : [{ type: "text" as const, text: buildHistoryText(args.previousInstructions) }]),
        pngBlock(images[0]),
        {
          type: "text",
          text:
            args.draft || hasDraft
              ? master
                ? buildMasterDraftText(master, { subject: args.instruction, maxStrokes: c.DRAFT_MAX_STROKES, planField: c.PLAN_FIELD })
                : buildDraftText({ instruction: args.instruction, maxStrokes: c.DRAFT_MAX_STROKES, planField: c.PLAN_FIELD })
              : text(firstStep, false),
        },
      ],
    },
  ];
  /** The step of the call in the next turn. */
  let k = firstStep;
  turns.forEach((turn, i) => {
    const id = paintCallId(turn.assistant);
    messages.push({ role: "assistant", content: withoutRemark(turn.assistant) as unknown as Anthropic.ContentBlockParam[] });
    let content: Anthropic.ToolResultBlockParam["content"];
    if (turn.draft) {
      // The draft painted nothing on the real canvas: show the scratch canvas, then ask for step 1.
      const after = `${buildAfterDraftText({ cutOff: turn.cutOff, warnings: turn.warnings, surface: master ? "sheet" : undefined })}\n\n${text(k, false, undefined, undefined, true)}`;
      content = [pngBlock(turn.draftImage!), { type: "text", text: after }];
    } else {
      total += turn.strokes;
      k++;
      content = [pngBlock(images[i + 1]), { type: "text", text: text(k, true, turn.cutOff, turn.warnings) }];
    }
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] });
  });

  // Cache the conversation so far: the next step of this instruction reads it.
  const last = messages[messages.length - 1].content as Anthropic.ContentBlockParam[];
  const lastBlock = last[last.length - 1] as Anthropic.TextBlockParam | Anthropic.ToolResultBlockParam;
  lastBlock.cache_control = { type: "ephemeral" };
  return messages;
}

/**
 * The assistant turn without the `remark` of its paint call: a master's remark
 * (MASTER_VOICE=remark) is for the person only, so Claude never reads it back.
 */
export function withoutRemark(content: Record<string, unknown>[]): Record<string, unknown>[] {
  return content.map((block) => {
    const input = block.input as Record<string, unknown> | undefined;
    if (block.type !== "tool_use" || !input || typeof input !== "object" || !("remark" in input)) return block;
    const { remark: _remark, ...rest } = input;
    return { ...block, input: rest };
  });
}

export function createPainter(c: ServerConfig, runLog: RunLog = createRunLog(c)) {
  const client = new Anthropic({ apiKey: c.ANTHROPIC_API_KEY || undefined });
  const policy = modelPolicy(c.MODEL, c.THINKING_BUDGET, c.MAX_OUTPUT_TOKENS, c.EFFORT);
  if (policy.effortNote) console.warn(`[vanbot] ${policy.effortNote}`);
  const tool = buildPaintTool(c);
  const systemPrompt = buildSystemPrompt(c, { toolForced: policy.forceTool });
  /** Each master's tool and system prompt, built once. */
  const masterSetups = new Map<string, { tool: Anthropic.Tool; system: string }>();
  const masterSetup = (m: Master) => {
    let setup = masterSetups.get(m.id);
    if (!setup) masterSetups.set(m.id, (setup = { tool: buildMasterPaintTool(c, m, c.MASTER_VOICE), system: buildMasterSystemPrompt(c, m, { toolForced: policy.forceTool, voice: c.MASTER_VOICE }) }));
    return setup;
  };

  console.log(
    `[vanbot] model=${c.MODEL} thinking=${policy.thinking?.type ?? "default"} effort=${policy.effort ?? "default"} tool_choice=${policy.forceTool ? "forced" : "auto"} plan=${c.PLAN_FIELD}${c.MASTER_VOICE !== "off" ? ` master_voice=${c.MASTER_VOICE}` : ""} steps=${minSteps(c)}..${c.MAX_STEPS_PER_INSTRUCTION}${c.STEP_PHASES ? " phases" : ""}`,
  );

  /**
   * Paint one step. Yields the plan and each stroke (sanitized) as soon as
   * Claude has written it completely, then returns the step's result. Errors
   * before the first item throw from the first `next()`, so the caller can
   * still answer with a plain HTTP error.
   */
  async function* paint(args: PaintArgs, signal?: AbortSignal): AsyncGenerator<PaintStreamItem, PaintResult, void> {
    if (!runLog.enabled) return yield* paintStep(args, signal);
    const rec: StepRecord = { strokes: [] };
    const t0 = Date.now();
    let error: PaintError | undefined;
    try {
      return yield* paintStep(args, signal, rec);
    } catch (err) {
      error = toPaintError(err);
      throw err;
    } finally {
      logStep(args, rec, Date.now() - t0, error);
    }
  }

  /** Write one step (and, first, its run's header) to the run log. */
  function logStep(args: PaintArgs, rec: StepRecord, durationMs: number, error?: PaintError) {
    const runId = args.runId ?? newRunId("api-");
    if (!runLog.has(runId)) runLog.append(runId, { type: "run", runId, pictureId: args.pictureId, ...rec.header });
    const step = rec.step ?? args.step;
    const { header: _h, strokes, ...rest } = rec;
    // The draft's result reaches the server with the next request (step 1's transcript).
    const draftTurn = args.transcript?.[0]?.draft ? args.transcript[0] : undefined;
    const draftImage = draftTurn?.draftImage && step === 1 ? runLog.png(`${runId}/draft.png`, draftTurn.draftImage) : undefined;
    runLog.append(runId, {
      type: "step",
      ...rest,
      step,
      durationMs,
      transcriptTurns: args.transcript?.length ?? 0,
      totalStrokesSoFar: args.totalStrokesSoFar,
      painted: strokes.length,
      image: runLog.png(`${runId}/step-${step}.png`, args.imageBase64),
      ...(draftImage ? { draftImage } : {}),
      ...(error ? { error: { message: error.message, status: error.status } } : {}),
      strokes,
    });
  }

  async function* paintStep(args: PaintArgs, signal?: AbortSignal, rec: StepRecord = { strokes: [] }): AsyncGenerator<PaintStreamItem, PaintResult, void> {
    const master = findMaster(args.style);
    const maxSteps = master ? masterSteps(master, c.MAX_STEPS_PER_INSTRUCTION) : c.MAX_STEPS_PER_INSTRUCTION;
    const minStepCount = master ? Math.min(master.minSteps, maxSteps) : minSteps(c);
    const stepStrokes = master ? masterStrokesPerStep(c, master) : c.MAX_STROKES_PER_STEP;
    const isDraft = args.draft === true;
    const maxStrokes = isDraft ? c.DRAFT_MAX_STROKES : stepStrokes;
    const step = Math.min(args.step, maxSteps);
    const messages = buildMessages(args, c, master);

    // Tools render before the system prompt, so the first breakpoint caches both.
    // The style block gets its own breakpoint, so switching styles still reuses
    // the cached base prompt.
    const style = findStyle(args.style) ?? findStyle(c.DEFAULT_STYLE)!;
    const userMedium = isMedium(args.medium) ? args.medium : undefined;
    const userPaper = isPaper(args.paper) ? args.paper : undefined;
    const materials = paintingMaterials(style, userMedium);
    const stylePrompt = buildPaintingPrompt(style, userMedium);
    const system: Anthropic.TextBlockParam[] = master
      ? [{ type: "text", text: masterSetup(master).system, cache_control: { type: "ephemeral" } }]
      : [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }];
    if (!master && stylePrompt) system.push({ type: "text", text: stylePrompt, cache_control: { type: "ephemeral" } });

    const params: Anthropic.MessageStreamParams = {
      model: c.MODEL,
      max_tokens: c.MAX_OUTPUT_TOKENS,
      system,
      tools: [master ? masterSetup(master).tool : tool],
      tool_choice: policy.forceTool
        ? { type: "tool", name: PAINT_TOOL_NAME, disable_parallel_tool_use: true }
        : { type: "auto", disable_parallel_tool_use: true },
      messages,
    };
    if (policy.thinking) params.thinking = policy.thinking;
    if (policy.effort) params.output_config = { effort: policy.effort };
    rec.step = isDraft ? 0 : step;
    if (isDraft) rec.draft = true;
    rec.userText = userTexts(messages[messages.length - 1]);
    if (runLog.enabled) {
      rec.header = {
        instruction: args.instruction,
        previousInstructions: args.previousInstructions,
        style: master ? undefined : style.id,
        master: master?.id,
        medium: args.medium,
        paper: args.paper,
        materials: master ? { medium: master.medium, paper: master.paper } : { ...materials, paper: userPaper ?? c.PAPER_TEXTURE ?? materials.paper, medium: userMedium ?? materials.medium },
        model: c.MODEL,
        thinking: policy.thinking?.type ?? "default",
        effort: policy.effort ?? "default",
        toolChoice: policy.forceTool ? "forced" : "auto",
        maxSteps,
        minSteps: minStepCount,
        maxStrokes: stepStrokes,
        config: {
          canvas: [c.CANVAS_WIDTH, c.CANVAS_HEIGHT],
          background: c.BACKGROUND_COLOR,
          maxOutputTokens: c.MAX_OUTPUT_TOKENS,
          gridOverlay: c.GRID_OVERLAY,
          planField: c.PLAN_FIELD,
          ...(master ? { masterVoice: masterVoice(c.MASTER_VOICE, master, c.PLAN_FIELD) } : {}),
          stepPhases: c.STEP_PHASES,
          draftStep: c.DRAFT_STEP,
          draftMaxStrokes: c.DRAFT_MAX_STROKES,
          thinkingBudget: c.THINKING_BUDGET,
        },
        system: system.map((b) => runLog.text(b.text)),
        tool: runLog.text(JSON.stringify(params.tools, null, 1)),
      };
    }

    const tag = `[paint ${isDraft ? "draft" : `step ${step}/${maxSteps}`} ${master ? `master=${master.id}` : `style=${style.id}`}${messages.length > 1 ? ` turns=${(messages.length - 1) / 2}` : ""}]`;

    // Effect defaults: stroke field → medium chosen by the person → call-level
    // medium → the artist's own medium; texture: the artist's own texture
    // (only in its own medium) → the medium's preset; paper: chosen by the
    // person → PAPER_TEXTURE → the artist's own paper (only in its own medium)
    // → the medium's paper. Resolved here, so responses and saved logs carry
    // explicit values. The call-level medium comes before the strokes in the
    // tool input, so it is known by the time they stream in.
    let callMedium: string | undefined;
    const sanitizeOptions = () => ({
      canvasWidth: c.CANVAS_WIDTH,
      canvasHeight: c.CANVAS_HEIGHT,
      background: master?.background ?? c.BACKGROUND_COLOR,
      defaults: master ? { medium: master.medium, paper: master.paper } : {
        medium: userMedium ?? (isMedium(callMedium) ? callMedium : materials.medium),
        texture: materials.texture,
        paper: userPaper ?? c.PAPER_TEXTURE ?? materials.paper,
      },
    });
    let emitted = 0;
    let dropped = 0;
    let truncated = 0;
    /** Strokes seen in the tool input so far, valid or not (for the notes' numbering). */
    let seen = 0;
    const warnings: string[] = [];
    /** Brush use in this call (a master's per-call brush limits). */
    const brushCounts = new Map<string, number>();
    /**
     * Sanitize one stroke from the tool input; [] if it is dropped. A
     * master's stroke is first expanded from its brush and tone (a seal into
     * several strokes); the stroke limit counts the model's strokes.
     */
    const accept = (raw: unknown): SanitizedStroke[] => {
      const n = ++seen;
      const warn = (m: string) => warnings.push(`stroke ${n}: ${m}`);
      const plain = master
        ? expandMasterStroke(master, raw, warn, brushCounts)
        : [c.STROKE_FORMAT === "compact" ? expandCompactStroke(raw, warn) : raw];
      const strokes = plain.flatMap((p) => sanitizeStroke(p, sanitizeOptions(), warn) ?? []);
      if (strokes.length === 0) dropped++;
      else if (emitted >= maxStrokes) truncated++;
      else {
        emitted++;
        // Only a painted stroke uses up its brush's per-call allowance.
        if (master) countMasterStroke(master, raw, brushCounts);
        return strokes;
      }
      return [];
    };

    const stream = client.messages.stream(params, { signal });
    const scanner = new JsonObjectScanner("strokes");
    let toolIndex = -1;
    let planSent = false;
    let remarkSent = false;
    let message: Anthropic.Message | undefined;
    try {
      for await (const event of stream) {
        if (event.type === "content_block_start") {
          if (toolIndex < 0 && event.content_block.type === "tool_use" && event.content_block.name === PAINT_TOOL_NAME) toolIndex = event.index;
        } else if (event.type === "content_block_delta" && event.index === toolIndex && event.delta.type === "input_json_delta") {
          for (const ev of scanner.push(event.delta.partial_json)) {
            if (ev.type === "field") {
              if (ev.key === "medium" && typeof ev.value === "string") callMedium = ev.value.trim().toLowerCase();
              else if (ev.key === "plan" && typeof ev.value === "string" && ev.value.trim()) {
                planSent = true;
                rec.plan = ev.value.trim();
                yield { type: "plan", plan: ev.value.trim() };
              } else if (ev.key === "remark" && master && typeof ev.value === "string" && ev.value.trim()) {
                remarkSent = true;
                rec.remark = ev.value.trim();
                yield { type: "remark", remark: ev.value.trim() };
              }
            } else if (ev.type === "invalidItem") {
              dropped++;
              warnings.push(`stroke ${++seen}: not a valid JSON object; stroke dropped`);
            } else {
              for (const stroke of accept(ev.value)) {
                rec.strokes.push(stroke);
                yield { type: "stroke", stroke };
              }
            }
          }
        }
      }
      message = await stream.finalMessage();
    } catch (err) {
      if (emitted === 0 || err instanceof Anthropic.APIError || err instanceof Anthropic.APIUserAbortError) throw toPaintError(err);
      // Not an API error, after strokes were painted: the SDK could not parse
      // the tool input at its end, or the connection dropped. Keep what was
      // painted and let the next step continue in a fresh conversation.
      console.warn(`${tag} stream ended early after ${emitted} strokes: ${(err as Error).message}`);
      Object.assign(rec, { endedEarly: (err as Error).message, dropped, warnings, done: false });
      return { done: false, usage: { input: 0, output: 0 }, strokes: emitted };
    }

    const u = message.usage;
    const usage = { input: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens };
    rec.stopReason = message.stop_reason;
    rec.usage = { input: u.input_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens };
    rec.assistant = message.content;
    console.log(
      `${tag} stop=${message.stop_reason} tokens in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} cache_write=${u.cache_creation_input_tokens ?? 0} out=${u.output_tokens}`,
    );

    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category ?? "unspecified";
      console.warn(`${tag} refusal (category: ${category})${emitted ? ` after ${emitted} strokes` : ""}`);
      rec.refusal = category;
      throw new PaintError("Claude declined to paint this instruction.", 422);
    }

    const toolUse = message.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === PAINT_TOOL_NAME,
    );
    if (!toolUse && isDraft) {
      // No study: step 1 starts in a fresh conversation.
      console.warn(`${tag} no paint call in the response; going on without a draft`);
      rec.done = false;
      return { done: false, usage, strokes: 0 };
    }
    if (!toolUse) {
      // Possible with tool_choice auto: treat as zero strokes, done.
      console.warn(`${tag} no paint call in the response; treating as done with 0 strokes`);
      rec.done = true;
      return { done: true, usage, strokes: 0 };
    }

    const input = (toolUse.input ?? {}) as { plan?: unknown; remark?: unknown; medium?: unknown; strokes?: unknown; done?: unknown };
    const plan = typeof input.plan === "string" ? input.plan.trim() : "";
    if (plan) console.log(`${tag} plan: ${plan}`);
    if (plan) rec.plan = plan;
    // Not streamed (no input deltas were streamed): send it now.
    if (plan && !planSent) yield { type: "plan", plan };
    if (scanner.length === 0 && Array.isArray(input.strokes)) {
      // No input deltas were streamed (not expected): use the final input.
      if (typeof input.medium === "string") callMedium = input.medium.trim().toLowerCase();
      for (const raw of input.strokes) {
        for (const stroke of accept(raw)) {
          rec.strokes.push(stroke);
          yield { type: "stroke", stroke };
        }
      }
    }

    const remark = master && typeof input.remark === "string" ? input.remark.trim() : "";
    if (remark) {
      console.log(`${tag} remark: ${remark}`);
      rec.remark = remark;
      if (!remarkSent) yield { type: "remark", remark };
    }

    let done = input.done !== false; // missing/invalid done counts as finished
    const cutOff = message.stop_reason === "max_tokens";
    if (cutOff) {
      console.warn(`${tag} hit MAX_OUTPUT_TOKENS; the stroke list was cut off`);
      done = false; // let the next step continue the work
    }
    if (isDraft) {
      done = false; // the draft is never the painting: step 1 follows
    } else if (done && step < minStepCount && emitted > 0) {
      // Too early to stop: the next step reviews the result and continues.
      // A step that paints nothing may stop at any time (nothing to change).
      console.log(`${tag} done=true before step ${minStepCount} (${master ? "the master's minimum" : "MIN_STEPS_PER_INSTRUCTION"}); continuing`);
      done = false;
    }
    console.log(
      `${tag} strokes=${emitted}${dropped ? ` dropped=${dropped}` : ""}${truncated ? ` truncated=${truncated}` : ""} done=${done}`,
    );
    if (truncated) warnings.push(`${truncated} stroke${truncated > 1 ? "s" : ""} past the limit of ${maxStrokes} per call ignored`);
    if (warnings.length) console.log(`${tag} stroke notes:\n  ${warnings.join("\n  ")}`);
    Object.assign(rec, { done, cutOff, dropped, truncated, warnings });
    // The reply goes back verbatim as the next step's transcript entry.
    const assistant = JSON.parse(JSON.stringify(message.content)) as Record<string, unknown>[];
    return { done, usage, turn: { assistant, cutOff, ...(warnings.length ? { warnings } : {}) }, strokes: emitted };
  }

  return { paint, policy, systemPrompt, tool, runLog };
}

/** Run a whole step and collect its strokes (for scripts). */
export async function collectPaint(run: AsyncGenerator<PaintStreamItem, PaintResult, void>) {
  const strokes: SanitizedStroke[] = [];
  let plan: string | undefined;
  for (;;) {
    const r = await run.next();
    if (r.done) return { ...r.value, strokes, plan };
    if (r.value.type === "stroke") strokes.push(r.value.stroke);
    else if (r.value.type === "plan") plan = r.value.plan;
  }
}

export function toPaintError(err: unknown): PaintError {
  if (err instanceof PaintError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new PaintError("Request cancelled", 499);
  if (err instanceof Anthropic.AuthenticationError)
    return new PaintError("The server's Anthropic API key is missing or invalid (check ANTHROPIC_API_KEY in .env).", 502);
  if (err instanceof Anthropic.PermissionDeniedError) return new PaintError(`Anthropic API: permission denied: ${err.message}`, 502);
  if (err instanceof Anthropic.NotFoundError) return new PaintError(`Anthropic API: model not found (MODEL in .env?): ${err.message}`, 502);
  if (err instanceof Anthropic.RateLimitError) return new PaintError("Anthropic API rate limit reached; try again shortly.", 429);
  if (err instanceof Anthropic.BadRequestError) return new PaintError(`Anthropic API rejected the request: ${err.message}`, 502);
  if (err instanceof Anthropic.APIConnectionError) return new PaintError("Could not reach the Anthropic API.", 502);
  if (err instanceof Anthropic.APIError) return new PaintError(`Anthropic API error ${err.status ?? ""}: ${err.message}`, 502);
  if (err instanceof Anthropic.AnthropicError) return new PaintError(`Anthropic SDK error: ${err.message}`, 500);
  console.error(err);
  return new PaintError("Internal server error", 500);
}
