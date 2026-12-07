import Anthropic from "@anthropic-ai/sdk";
import { findStyle, isMedium, isPaper, sanitizeStrokes, type PaintResponse } from "@vanbot/shared";
import type { ServerConfig } from "./config.js";
import { buildPaintTool, PAINT_TOOL_NAME } from "./paint-tool.js";
import { buildHistoryText, buildInstructionText, buildStylePrompt, buildSystemPrompt } from "./prompt.js";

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
 */
export interface ModelPolicy {
  thinking: Anthropic.ThinkingConfigParam | undefined;
  /** Force the paint tool via tool_choice (else `auto` + prompt instruction). */
  forceTool: boolean;
}

const LEGACY_BUDGET_MODELS = /^claude-(haiku-4-5|sonnet-4-5|opus-4-5|opus-4-1|opus-4-0|sonnet-4-0|opus-4|sonnet-4|3)/;
const NO_FORCED_TOOL = /^claude-(opus-5-5|sonnet-5-5|fable-5-[1-9]|mythos-5-[1-9])/;
const CANNOT_DISABLE_THINKING = /^claude-(opus-5-5|fable|mythos)/;
const BETWEEN_TOOLS_ONLY = /^claude-sonnet-5-5/;

export function modelPolicy(model: string, thinkingBudget: number, maxTokens: number): ModelPolicy {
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
  /** Style persona id; unknown or missing ids use DEFAULT_STYLE. */
  style?: string;
  /** Medium the person chose; replaces the style's default (and the model's call-level medium). */
  medium?: string;
  /** Paper the person chose; replaces PAPER_TEXTURE and the style's default. */
  paper?: string;
}

export class PaintError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function createPainter(c: ServerConfig) {
  const client = new Anthropic({ apiKey: c.ANTHROPIC_API_KEY || undefined });
  const policy = modelPolicy(c.MODEL, c.THINKING_BUDGET, c.MAX_OUTPUT_TOKENS);
  const tool = buildPaintTool(c);
  const systemPrompt = buildSystemPrompt(c, { toolForced: policy.forceTool });

  console.log(
    `[vanbot] model=${c.MODEL} thinking=${policy.thinking?.type ?? "default"} tool_choice=${policy.forceTool ? "forced" : "auto"} plan=${c.PLAN_FIELD}`,
  );

  async function paint(args: PaintArgs, signal?: AbortSignal): Promise<PaintResponse> {
    const step = Math.min(args.step, c.MAX_STEPS_PER_INSTRUCTION);
    const content: Anthropic.ContentBlockParam[] = [
      { type: "text", text: buildHistoryText(args.previousInstructions) },
      { type: "image", source: { type: "base64", media_type: "image/png", data: args.imageBase64 } },
      {
        type: "text",
        text: buildInstructionText({
          instruction: args.instruction,
          step,
          maxSteps: c.MAX_STEPS_PER_INSTRUCTION,
          totalStrokesSoFar: args.totalStrokesSoFar,
          planField: c.PLAN_FIELD,
        }),
      },
    ];

    // Tools render before the system prompt, so the first breakpoint caches both.
    // The style block gets its own breakpoint, so switching styles still reuses
    // the cached base prompt.
    const style = findStyle(args.style) ?? findStyle(c.DEFAULT_STYLE)!;
    const userMedium = isMedium(args.medium) ? args.medium : undefined;
    const userPaper = isPaper(args.paper) ? args.paper : undefined;
    const stylePrompt = buildStylePrompt(style, userMedium);
    const system: Anthropic.TextBlockParam[] = [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }];
    if (stylePrompt) system.push({ type: "text", text: stylePrompt, cache_control: { type: "ephemeral" } });

    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: c.MODEL,
      max_tokens: c.MAX_OUTPUT_TOKENS,
      system,
      tools: [tool],
      tool_choice: policy.forceTool
        ? { type: "tool", name: PAINT_TOOL_NAME, disable_parallel_tool_use: true }
        : { type: "auto", disable_parallel_tool_use: true },
      messages: [{ role: "user", content }],
    };
    if (policy.thinking) params.thinking = policy.thinking;

    let message: Anthropic.Message;
    try {
      message = await client.messages.create(params, { signal });
    } catch (err) {
      throw toPaintError(err);
    }

    const u = message.usage;
    const usage = { input: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens };
    const tag = `[paint step ${step}/${c.MAX_STEPS_PER_INSTRUCTION} style=${style.id}]`;
    console.log(
      `${tag} stop=${message.stop_reason} tokens in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} cache_write=${u.cache_creation_input_tokens ?? 0} out=${u.output_tokens}`,
    );

    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category ?? "unspecified";
      console.warn(`${tag} refusal (category: ${category})`);
      throw new PaintError("Claude declined to paint this instruction.", 422);
    }

    const toolUse = message.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === PAINT_TOOL_NAME,
    );
    if (!toolUse) {
      // Possible with tool_choice auto: treat as zero strokes, done.
      console.warn(`${tag} no paint call in the response; treating as done with 0 strokes`);
      return { strokes: [], done: true, usage };
    }

    const input = (toolUse.input ?? {}) as { plan?: unknown; medium?: unknown; strokes?: unknown; done?: unknown };
    if (typeof input.plan === "string" && input.plan.trim()) console.log(`${tag} plan: ${input.plan.trim()}`);

    // Effect defaults: stroke field → medium chosen by the person → call-level
    // medium → style persona → "digital"; paper: chosen by the person →
    // PAPER_TEXTURE → style persona → smooth. Resolved here, so responses and
    // saved logs carry explicit values.
    const callMedium = typeof input.medium === "string" ? input.medium.trim().toLowerCase() : undefined;
    const { strokes, dropped, truncated } = sanitizeStrokes(input.strokes, {
      canvasWidth: c.CANVAS_WIDTH,
      canvasHeight: c.CANVAS_HEIGHT,
      maxStrokes: c.MAX_STROKES_PER_STEP,
      defaults: {
        medium: userMedium ?? (isMedium(callMedium) ? callMedium : style.defaultMedium),
        texture: style.defaultTexture,
        paper: userPaper ?? c.PAPER_TEXTURE ?? style.defaultPaper,
      },
    });
    let done = input.done !== false; // missing/invalid done counts as finished
    if (message.stop_reason === "max_tokens") {
      console.warn(`${tag} hit MAX_OUTPUT_TOKENS; the stroke list may be cut off`);
      done = false; // let the next step continue the work
    }
    console.log(
      `${tag} strokes=${strokes.length}${dropped ? ` dropped=${dropped}` : ""}${truncated ? ` truncated=${truncated}` : ""} done=${done}`,
    );
    return { strokes, done, usage };
  }

  return { paint, policy, systemPrompt, tool };
}

function toPaintError(err: unknown): PaintError {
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
