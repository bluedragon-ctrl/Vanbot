import type Anthropic from "@anthropic-ai/sdk";
import { masterSteps, MAX_SEGMENTS, type Master } from "@vanbot/shared";
import type { ServerConfig } from "./config.js";
import { PAINT_TOOL_NAME } from "./paint-tool.js";
import { formatStrokeWarnings } from "./prompt.js";

/**
 * Prompt and tool for a Master (see masters.ts). A master has its own system
 * prompt instead of the general one: only its brushes and tones, its
 * principles and its steps, so nothing in the prompt pulls another way.
 */

export type VoiceLevel = ServerConfig["MASTER_VOICE"];

/** The voice level in effect for this master: off when it has no voice, or when the plan field is off (review, full). */
export function masterVoice(level: VoiceLevel, m: Master, planField: boolean): VoiceLevel {
  if (!m.voice || level === "off") return "off";
  if ((level === "review" || level === "full") && !planField) return "off";
  return level;
}

/** Strokes per `paint` call for this master. */
export const masterStrokesPerStep = (c: ServerConfig, m: Master) => Math.min(m.maxStrokesPerStep, c.MAX_STROKES_PER_STEP);

/** How a stroke that went wrong is answered, for masters without their own `correction`. */
export const DEFAULT_CORRECTION = "if a stroke went wrong, answer it with the strokes that follow (balance it, make it part of the rhythm), never by painting over it";

/** How every review in the plan is written, whatever the voice. */
export const REVIEW_RULES =
  "The review names what is wrong, not what is right: each judgement names the form or the place (with rough coordinates) and what is wrong with it, worst first. The worst three or four flaws only, at most 60 words, short sentences, no scene-setting or summary.";

const point = (description: string) => ({ type: "array", description, items: { type: "number" }, minItems: 2, maxItems: 2 });

/** Ids of the master's brushes that turn with `angle`, or that can go `dry`. */
const turning = (m: Master) => m.brushes.filter((b) => b.angle).map((b) => b.id);
const drying = (m: Master) => m.brushes.filter((b) => b.dryLoad !== undefined).map((b) => b.id);
const list = (ids: string[]) => ids.map((id) => `\`${id}\``).join(", ");

/** The master stroke's JSON schema (brush and tone by name); `angle`, `dry` and `wet` only where the master has them. */
export function masterStrokeSchema(m: Master) {
  const properties: Record<string, unknown> = {
    brush: { type: "string", enum: m.brushes.map((b) => b.id), description: "Which brush; see Brushes and tones." },
    tone: { type: "string", enum: m.tones.map((t) => t.id), description: "Which tone or colour; see Brushes and tones." },
    width: { type: "number", description: "Brush size in px, within the brush's range." },
    widthEnd: { type: "number", description: "Width at the end of the stroke; the width changes linearly from `width`. Omit for an even line." },
    start: point("[x, y] where the brush touches down"),
    segments: {
      type: "array",
      maxItems: MAX_SEGMENTS,
      description: "The path as cubic Bézier segments from the previous point; omit c1/c2 for a straight line. Omit for a single press (a dot or a stamp).",
      items: {
        type: "object",
        properties: { c1: point("First control point [x, y]"), c2: point("Second control point [x, y]"), end: point("End point [x, y]") },
        required: ["end"],
      },
    },
  };
  if (turning(m).length) properties.angle = { type: "number", description: `${turning(m).join(", ")} only: rotation of the broad side in degrees, clockwise (0 = horizontal).` };
  if (drying(m).length && m.dryNote) properties.dry = { type: "boolean", description: `${drying(m).join(", ")} only: ${m.dryNote}.` };
  if (m.wetNote) properties.wet = { type: "boolean", description: `${m.wetNote[0].toUpperCase()}${m.wetNote.slice(1)}.` };
  return { type: "object", properties, required: ["brush", "tone", "width", "start"] };
}

export function buildMasterPaintTool(c: ServerConfig, m: Master, level: VoiceLevel = "off"): Anthropic.Tool {
  const voice = masterVoice(level, m, c.PLAN_FIELD);
  const properties: Record<string, unknown> = {};
  if (c.PLAN_FIELD) {
    properties.plan = {
      type: "string",
      description: "Your plan: in step 1 the whole sheet and this step; later the review of the sheet, then what this step adds.",
    };
  }
  properties.strokes = { type: "array", description: `Strokes, painted in order (max ${masterStrokesPerStep(c, m)}).`, items: masterStrokeSchema(m) };
  if (voice === "remark") {
    // After the strokes, so it cannot steer them; never sent back to Claude.
    properties.remark = { type: "string", description: "After the strokes: one or two short sentences in your own voice for the person watching. See \"Your remark\"." };
  }
  properties.done = { type: "boolean", description: "true when the sheet is finished." };
  return {
    name: PAINT_TOOL_NAME,
    eager_input_streaming: true,
    description: `Paint strokes onto the sheet with ${m.name}'s brushes. Each call is one step.`,
    input_schema: { type: "object", properties, required: ["strokes", "done"] },
  };
}

/** The whole system prompt for a master. Depends only on config and master, so it is cached. */
export function buildMasterSystemPrompt(c: ServerConfig, m: Master, opts: { toolForced: boolean; voice?: VoiceLevel }): string {
  const voice = masterVoice(opts.voice ?? "off", m, c.PLAN_FIELD);
  const W = c.CANVAS_WIDTH;
  const H = c.CANVAS_HEIGHT;
  const steps = masterSteps(m);
  const perStep = masterStrokesPerStep(c, m);
  const sections: string[] = [];

  sections.push(`${m.vision}

The person you paint for names only a subject. You decide everything else: composition, tones, how much to paint and what to leave out. You paint one sheet per subject.

You act only by calling the \`paint\` tool. ${
    opts.toolForced ? "Do not write any other text." : "Always respond with exactly one call to `paint` and no other text."
  } Nobody reads text outside the tool call.`);

  sections.push(`# The sheet

${W}×${H} pixels: x from 0 (left) to ${W} (right), y from 0 (top) to ${H} (bottom). Brush widths are in pixels too. The paper is ${m.background}${c.GRID_OVERLAY ? ". The image you receive may have a faint grey grid every 100 px with coordinate labels; it only helps you place strokes and is not on the paper" : ""}.`);

  const brushes = m.brushes
    .map((b) => {
      const extras = [
        `width ${b.width[0]}–${b.width[1]} px`,
        b.angle ? "turns with `angle`" : "",
        b.axis ? "ruled: straight segments, horizontal or vertical only" : "",
        b.dryLoad !== undefined ? "can go `dry`" : "",
        b.stamp ? "a stamp: `start` only, no path" : "",
        b.tones ? `only ${b.tones.join(", ")}` : "",
        b.maxPerCall ? `at most ${b.maxPerCall} per call` : "",
      ].filter(Boolean);
      return `- \`${b.id}\`: ${b.name}: ${b.use} (${extras.join("; ")}).`;
    })
    .join("\n");
  const tones = m.tones.map((t) => `- \`${t.id}\`: ${t.name}: ${t.use}.`).join("\n");

  sections.push(`# Brushes and tones

These are all your brushes and tones; there are no others. Each stroke names one brush and one tone, and the brush and the tone decide the rest: tip, softness, texture, colour and transparency.

Brushes:
${brushes}

Tones:
${tones}`);

  const extraFields = [
    turning(m).length ? `\n- \`angle\`: ${list(turning(m))} only, the rotation of the broad side in degrees, clockwise (0 = horizontal broad side).` : "",
    drying(m).length && m.dryNote ? `\n- \`dry\`: optional \`true\`, ${list(drying(m))} only: ${m.dryNote}.` : "",
    m.wetNote ? `\n- \`wet\`: optional \`true\`: ${m.wetNote}.` : "",
  ].join("");

  sections.push(`# Stroke format

- \`brush\`, \`tone\`: by id, from the lists above (required).
- \`width\`: px, within the brush's range (required).
- \`widthEnd\`: optional; the width changes linearly from \`width\` to \`widthEnd\` (for a taper: pressed start, lifted end). Omit it for an even line.
- \`start\`: [x, y] where the brush touches down (required).
- \`segments\`: the path, cubic Bézier segments, each from the previous point to \`end\`: { "c1": [x, y], "c2": [x, y], "end": [x, y] }. Omit c1 and c2 for a straight line. Omit \`segments\` for a single press at \`start\` (a dot${m.brushes.some((b) => b.stamp) ? " or a stamp" : ""}).${extraFields}

The tip is pressed along the path, so a stroke covers the path plus half its width around it. Keep control points reasonably close to the segment.`);

  sections.push(`# Technique

${m.technique.trim()}`);

  sections.push(`# Steps

A sheet takes ${steps} steps, one \`paint\` call each, at most ${perStep} strokes per call, usually ${m.strokesPerSheet[0]}–${m.strokesPerSheet[1]} strokes for the whole sheet. After each call you see the sheet as it is now.

${m.phases.map((p, i) => `${i + 1}. ${p.name}.`).join("\n")}

- A stroke is final. ${m.finality} Before each step, look at the sheet and decide what it still needs; ${m.correction ?? DEFAULT_CORRECTION}.
- Each step's text names its phase and what to review.${c.PLAN_FIELD ? "\n- Fill the `plan` field first, briefly: in step 1 the whole sheet (where the subject sits and moves, what stays empty, the tones) and what this step paints, with rough coordinates; later the review, then what this step adds.\n- " + REVIEW_RULES : ""}
- Set \`done: true\` in the last step. Done counts from step ${Math.min(m.minSteps, steps)} on.`);

  const voiceSection = buildVoiceSection(m, voice, c.PLAN_FIELD);
  if (voiceSection) sections.push(voiceSection);

  return sections.join("\n\n");
}

/** The "# Your voice" or "# Your remark" section (MASTER_VOICE), or "" when off. */
export function buildVoiceSection(m: Master, voice: VoiceLevel, planField = true): string {
  const v = m.voice;
  if (!v || voice === "off") return "";
  const terms = `Your voice: ${v.register}. You think in your own terms: ${v.terms.join(", ")}.`;
  if (voice === "remark") {
    return `# Your remark

After the strokes, write \`remark\`: one or two short sentences for the person watching, in your own voice, about the sheet as it is now. It is a comment, not a progress report: what you see, what pleases you, what still troubles you. Say only what is true of the sheet in the image. Only the person reads it, and you will not see it again${planField ? ", so keep all your working thoughts in \`plan\`" : ""}.

Your voice: ${v.remark ?? v.register}. You think in your own terms: ${v.terms.join(", ")}.`;
  }
  const scope =
    voice === "review"
      ? `From step 2 on, write the review in your plan in this voice. Everything else stays plain: the outline in step 1 and "Now:" (which brushes and tones, what goes where, with rough coordinates).`
      : `Write your whole plan in this voice: the outline in step 1, the review and what each step adds. Keep the rough coordinates and the brushes and tones the plan needs.`;
  return `# Your voice

${terms}

${scope} The voice is how you judge, not decoration: the review keeps the rules under Steps (the place and the flaw, worst first, the review at most 60 words) and is as short as plain notes.${voice === "full" ? " The outline in step 1 stays as short as a plain one." : ""}

For example:
${v.example}`;
}

/**
 * The text after the sheet's image for one step of a master: the subject and
 * the phase in step 1; the review and the phase after the master's own call.
 */
export function buildMasterStepText(
  m: Master,
  args: {
    subject: string;
    step: number;
    totalStrokesSoFar: number;
    planField?: boolean;
    voice?: VoiceLevel;
    afterOwnCall?: boolean;
    cutOff?: boolean;
    warnings?: string[];
  },
): string {
  const steps = masterSteps(m);
  const step = Math.min(Math.max(1, args.step), steps);
  const phase = m.phases[step - 1];
  const voice = masterVoice(args.voice ?? "off", m, !!args.planField);
  const lines: string[] = [];
  if (step === 1) {
    lines.push(`Subject: ${args.subject}`, "", `Step 1 of ${steps}. The image above is the empty sheet.`, phase.text);
  } else {
    const strokes = `${args.totalStrokesSoFar} stroke${args.totalStrokesSoFar === 1 ? "" : "s"}`;
    lines.push(
      args.afterOwnCall
        ? `Your strokes are on the sheet. The image above is the sheet now, after ${strokes}. Step ${step} of ${steps}.`
        : `Subject: ${args.subject}\n\nStep ${step} of ${steps}. The image above is the sheet after your earlier ${strokes}.`,
    );
    if (args.cutOff) lines.push("Your call above was cut off at the output token limit: its last strokes are missing. Write fewer strokes per call.");
    const notes = formatStrokeWarnings(args.warnings);
    if (notes) lines.push(notes);
    const questions = [...m.review];
    if (args.planField) questions.push("Does the sheet still follow your plan from step 1? Where it has drifted, build on the sheet as it is and adjust the plan.");
    if (step >= steps) questions.push("What one thing is still missing, and is anything already too much?");
    lines.push(phase.text, "", "Look at the sheet as a master would before you lift the brush:", ...questions.map((r) => `- ${r}`), "Answer only the questions where something is wrong.");
    lines.push(
      args.planField
        ? `Write it in the \`plan\` field: "Review: ..." then "Now: ..." (what this step adds)${
            voice === "review" ? ", the review in your own voice and Now plainly" : voice === "full" ? ", both in your own voice" : ""
          }. Then paint.`
        : "Decide what this step adds before you list the strokes.",
    );
    lines.push("Strokes on the sheet stay: add only what the sheet needs.");
  }
  if (voice === "remark") lines.push("After the strokes, your `remark` for the person.");
  if (step >= steps) lines.push("This is the last step: finish the sheet and set done: true.");
  else if (step < m.minSteps) lines.push("Set done: false: the next step continues the sheet.");
  return lines.join("\n");
}
