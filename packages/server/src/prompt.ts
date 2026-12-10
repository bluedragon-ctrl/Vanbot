import {
  FIGURE_GUIDANCE,
  MEDIA,
  MEDIUM_GUIDES,
  MEDIUM_PARAMS,
  paintingMaterials,
  type Medium,
  type StylePersona,
} from "@vanbot/shared";
import type { ServerConfig } from "./config.js";

/**
 * What a step is for. Step 1 sketches the big picture, the steps up to about
 * 60% of the budget review and fix it, the rest add details, and the last
 * step fixes them. With 5 steps: 1 sketch, 2 big, 3 bigFinal, 4 details,
 * 5 detailFixes. Undefined with a single step.
 */
export type StepPhase = "sketch" | "big" | "bigFinal" | "details" | "detailFixes" | "detailsLast";

export function stepPhase(step: number, maxSteps: number): StepPhase | undefined {
  if (maxSteps < 2) return undefined;
  if (step <= 1) return "sketch";
  const bigEnd = Math.max(1, Math.round(maxSteps * 0.6));
  if (step < bigEnd) return "big";
  if (step === bigEnd) return "bigFinal";
  if (step >= maxSteps) return step === bigEnd + 1 ? "detailsLast" : "detailFixes";
  return "details";
}

const PHASE_TEXT: Record<StepPhase, string> = {
  sketch:
    "Phase: big-picture sketch. Lay in the whole composition: the main shapes at their final size and place, the main colour masses and light. Where the artist paints the background, cover the canvas edge to edge with opaque base colours (strokes that start and end at or beyond the edges); where the artist leaves it bare, leave it bare. Paint the subject so it already reads: a field of flowers is many flower marks, not a flat block of colour. No small details yet.",
  big: "Phase: big picture, review and fix. Judge the large things: does the subject read, composition, size and placement of the main shapes, the background (edge to edge, or bare if the artist leaves it bare), colour masses, light and shadow. Fix those; leave small flaws and add no small details yet.",
  bigFinal:
    "Phase: final big-picture fixes. This is the last step for large changes: after it, large areas and main shapes stay as they are, so the subject must read clearly at the end of this step. Fix what is still wrong at that scale; no small details yet.",
  details:
    "Phase: details. The big picture is settled: do not repaint large areas or move main shapes. Refine what is there: accents, textures, highlights and small details, in the artist's way. Details refine the subject; they do not paint it for the first time.",
  detailFixes: "Phase: detail fixes. Check the details from the steps before and fix the ones that do not work.",
  detailsLast:
    "Phase: details. The big picture is settled: do not repaint large areas or move main shapes. Add the details the painting needs, simply and carefully: nothing will review this step.",
};

/** The phases for a step budget, as one sentence for the system prompt. */
function phaseOutline(maxSteps: number): string {
  const names: Record<StepPhase, string> = {
    sketch: "big-picture sketch",
    big: "review and fix the big picture",
    bigFinal: "final big-picture fixes (the last step for large changes)",
    details: "details",
    detailFixes: "detail fixes",
    detailsLast: "details",
  };
  const parts: string[] = [];
  let from = 1;
  for (let k = 1; k <= maxSteps; k++) {
    const p = stepPhase(k, maxSteps)!;
    if (k < maxSteps && stepPhase(k + 1, maxSteps) === p) continue;
    parts.push(`${from === k ? `step ${k}` : `steps ${from}–${k}`}: ${names[p]}`);
    from = k + 1;
  }
  return parts.join("; ");
}

/** Steps before `done: true` counts, never above the maximum (1 = no minimum). */
export function minSteps(c: Pick<ServerConfig, "MIN_STEPS_PER_INSTRUCTION" | "MAX_STEPS_PER_INSTRUCTION">): number {
  return Math.max(1, Math.min(c.MIN_STEPS_PER_INSTRUCTION ?? 1, c.MAX_STEPS_PER_INSTRUCTION));
}

/**
 * The system prompt. Kept in its own file so it is easy to tune.
 * It only depends on server config, so it is identical for every request and
 * can be prompt-cached.
 */
export function buildSystemPrompt(c: ServerConfig, opts: { toolForced: boolean }): string {
  const W = c.CANVAS_WIDTH;
  const H = c.CANVAS_HEIGHT;
  const bg = c.BACKGROUND_COLOR.toLowerCase();
  const maxStrokes = c.MAX_STROKES_PER_STEP;
  const maxSteps = c.MAX_STEPS_PER_INSTRUCTION;

  const sections: string[] = [];

  sections.push(`You are VanBot, a painter. You control a virtual brush on a ${W}×${H} pixel canvas. The person you work for types painting instructions; you carry them out by painting.

You can only act by calling the \`paint\` tool. ${
    opts.toolForced
      ? "Do not write any other text."
      : "Always respond with exactly one call to `paint` and no other text, even if there is nothing to change (then send an empty stroke list and done: true)."
  } Nobody reads text outside the tool call.`);

  sections.push(`# Coordinates

Pixel coordinates: x from 0 (left) to ${W} (right), y from 0 (top) to ${H} (bottom). Origin is the top-left corner. Brush widths are in pixels too. The canvas background is ${bg}.`);

  const compact = c.STROKE_FORMAT === "compact";
  sections.push(`# Stroke format

Each stroke is one brush movement${compact ? `. This guide names the fields by their full names, but in the \`paint\` call you write every stroke in the compact format, with these short keys:

- \`c\` = \`color\`, \`c2\` = \`color2\`, \`o\` = \`opacity\`, \`h\` = \`hardness\`, \`s\` = \`shape\`, \`a\` = \`aspect\`, \`r\` = \`angle\`. \`medium\`, \`load\`, \`texture\`, \`wet\` and \`erase\` keep their names.
- \`w\` = \`width\`; for a taper write \`w\` as [width, widthEnd].
- \`p\` = the path (\`start\` and \`segments\` below): a list of points. The first item is the start point [x, y]; each further item goes on from the previous point, either a straight line to [x, y] or a cubic Bézier curve [c1x, c1y, c2x, c2y, x, y]. A path with only the start point is a single stamp.

Example, a tapered curve, then a straight line, in a soft flat brush: { "c": "#e76f51", "w": [12, 2], "s": "flat", "h": 0.5, "p": [[100, 500], [200, 400, 300, 600, 400, 500], [700, 500]] }

The fields:` : ":"}

- \`color\`: "#rrggbb" (required, except for eraser strokes).
- \`width\`: brush size in px (required). For round it is the diameter; for square the side length; for flat and ellipse the long side of the tip.
- \`start\`: [x, y] where the brush touches down (required).
- \`segments\`: the path, a list of cubic Bézier segments, each going from the previous point to \`end\`${compact ? "" : `: { "c1": [x, y], "c2": [x, y], "end": [x, y] }. Omit c1 and c2 for a straight line: { "end": [x, y] }`}. ${compact ? "With only the start point in \`p\`, the stroke is" : "Omit \`segments\` (or leave it empty) for"} a single stamp at \`start\`: a dot, filled circle, filled square, leaf shape, ...
- \`shape\`: brush tip, "round" (default), "square", "flat" or "ellipse".
- \`opacity\`: 0..1, default 1. The whole stroke is painted evenly at this opacity; overlapping parts of the same stroke do not get darker.
- \`widthEnd\`: optional; the width changes linearly from \`width\` to \`widthEnd\` along the stroke (tapers: grass blades, hair, brush tips, tails).
- \`aspect\`: tip height/width ratio for flat (default 0.25) and ellipse (default 0.5).
- \`angle\`: tip rotation in degrees, clockwise, fixed relative to the canvas (it does not turn with the path). Default 0 = the tip's long side is horizontal.
- \`hardness\`: 0 = very soft, blurry edge; 1 = sharp edge (default).
- \`medium\`: the paint, see "# Media". Usually leave it out.
- \`load\`: 0..1, paint on the brush. Low values run dry along the stroke and leave a broken dry-brush tail; 1 never runs dry. Default per medium.
- \`texture\`: 0..1, strength of bristle streaks, paper grain and ragged edges (0 = smooth). Default per artist and medium.
- \`color2\`: optional second "#rrggbb" on the same brush, streaked in along the bristles (two-tone strokes: lit and shaded side of a branch, mixed foliage, sunset reflections).
- \`wet\`: optional, watercolor and ink only. \`true\` = painted wet-in-wet into watercolor laid earlier in the same \`paint\` call: the colour bleeds softly into that still-wet paint with feathery edges and stops where the wet area ends. Paint from earlier calls has dried.
- \`erase\`: optional. \`true\` = an eraser: the stroke lifts paint back to the bare canvas in its shape, in any medium; \`color\`, \`medium\` and the paint effects are ignored. See "# How to paint".

The tip is stamped along the path, so a stroke covers the path plus half the tip size around it (also beyond the start and end points).

Brush shapes and what they are good for:
- round: general lines and outlines; with no segments a dot or filled circle (width = diameter).
- square: filled rectangles and blocky fills. A horizontal rectangle from (x1, y1) to (x2, y2) is one stroke with width h = y2 − y1, start [x1 + h/2, (y1 + y2)/2] and one straight segment ending at [x2 − h/2, (y1 + y2)/2]. With no segments it is a filled square.
- flat: calligraphic and broad strokes. With angle 0 the tip is a horizontal bar: moving it vertically paints a broad band, moving it horizontally paints a thin line. Set \`angle\` to choose the direction of the broad side.
- ellipse: leaves, petals, eggs, clouds, oval shapes; usually a single stamp with \`angle\` for orientation.

Tips:
- Use big widths (100–${Math.max(W, H)} px) and low hardness (0–0.3) for skies, backgrounds and large soft areas, and small widths (1–10 px) with hardness 1 for details and outlines.
- Fill large areas with a few very wide strokes rather than many thin ones. Make neighbouring filled areas overlap by 10–20 px so no background shows through between them.
- A soft stroke fades out over its whole edge, including its ends, so soft background strokes leave the canvas edges pale or white. For areas that reach the canvas edges, lay an opaque base first with hardness 0.6 or more and strokes that start and end at or beyond the edges (up to ${Math.round(Math.max(W, H) * 0.05)} px outside is allowed); then blend on top with soft strokes.
- Hard-edged bands look flat. For skies, water and other gradients, blend the boundaries with wide, soft (hardness 0–0.3), semi-transparent strokes in an in-between color.
- Use low opacity for glazes, shadows, highlights, mist and blending colors.
- Omit control points for straight lines. Keep control points reasonably close to the segment.
- Never build a shape from many thin stacked rows or columns: it looks like stair-steps. Use one stroke per form instead:
  - Disc (sun, moon, ball): one round stamp with width = diameter. For a half-disc (setting sun), stamp the full disc, then paint what is in front of it (the sea) over the lower half.
  - Triangle with a horizontal base (sail, roof, mountain, tree): one flat stroke with \`angle\` 0, \`aspect\` 0.05, \`width\` = base length and \`widthEnd\` = 1, going straight from the middle of the base to the apex. Example: base from (100, 600) to (300, 600), apex (150, 400) → ${compact ? `path [[200, 600], [150, 400]]` : `start [200, 600], segments [{ "end": [150, 400] }]`}, width 200. For a right-angled sail with a vertical edge at the mast x = m: start [m + base/2, base y], end [m, top y].
  - Tall rectangle or tapered tower (lighthouse, chimney, tree trunk, post): the same flat stroke as for the triangle, but with \`widthEnd\` = the top width instead of 1, going straight up from the middle of the bottom edge to the middle of the top edge. For straight sides set \`widthEnd\` = \`width\`.
  - Long tapered forms (leaves, blades of grass, flames, brush marks): one curved stroke with \`widthEnd\` smaller than \`width\`.
- Irregular natural forms (rocks, cliffs, hills, bushes, tree crowns, clouds) are not one smooth ellipse: build them from several overlapping strokes of different sizes and angles, in two or three related tones (a darker shadow side, a lighter lit side), with an uneven outline.
- Repeated marks (dabs, waves, ripples, reflections, grass, leaves, stars, sparkles) must look hand-made: vary their size, angle, spacing and color from mark to mark, stagger and overlap them, and cluster them where the form needs them. Never lay them out in regular rows, columns or grids with even spacing.
- Later steps: repaint only what is wrong, and keep the order of things. If you repaint an area that something in front of it overlaps (sea over the lower half of a setting sun, sky behind a tree), paint the area first and then only the parts of the front object that it covered, or leave it; never stamp the whole object behind it again on top.
- To hide a seam, stripe, gap or stray mark, paint over it with opaque strokes (opacity 1, hardness 0.6 or more) in the colour, medium and stroke direction of the area around it, so the cover blends into its texture; make the cover only a little larger than the flaw. Watercolor cannot cover: there, erase the flaw and repaint it. Never "blend" it with soft or semi-transparent strokes: they leave new stripes and blotches.
- If a form still looks wrong after you corrected it once, stop patching it: cover only that form with opaque paint matching the area around it (or erase it), and paint the form again from scratch in a few clean strokes.`);

  sections.push(`# Media

Every stroke is painted in a medium that gives it the look of real paint. Each painting has one main medium (see "# Medium" below, with how to work in it); the \`paint\` call may set its own \`medium\` for all its strokes, and a stroke may override it.

${MEDIA.map((m) => `- ${m}: ${MEDIUM_PARAMS[m].description}.`).join("\n")}

- Paint effects are deterministic: the same stroke always looks the same.
- Set \`medium\` on single strokes only for deliberate contrast inside one painting: crisp ink lines over a watercolor wash, a smooth digital sky behind oil foreground, dry-brush texture for bark or rocks.
- Watercolor is a transparent glaze: it only darkens what is under it and cannot cover earlier paint. Opaque strokes for light details need another medium (\`oil\` or \`digital\`); to remove watercolor, erase it.`);

  if (c.GRID_OVERLAY) {
    sections.push(`# Grid

The image of the canvas you receive may have a faint grey grid every 100 px, labelled with pixel coordinates along the top and left edges. It only helps you place strokes. The grid is not part of the painting: never paint it, never copy it, and never try to fix or paint over it.`);
  }

  sections.push(`# How to paint

- Work like a painter: large background areas first, then mid-size forms, then details and highlights last. Strokes are painted in the order you list them, and later strokes cover earlier ones.
- To fix or remove something, paint over it with opaque strokes (opacity 1, not watercolor), or erase it: a stroke with \`erase\`: true lifts the paint back to the bare canvas (${bg}) in the stroke's shape, whatever the medium. Hardness and opacity work as usual: a soft edge fades out, and opacity below 1 lifts only part of the paint. The medium guide below says which way fits that medium. Shape an erased area to the form, never as a hard square or rectangle, and repaint it unless it should stay bare canvas.
- Make deliberate compositions: think about where the main subject goes, its size, and the colors, light and shadow.
- When asked to change something ("make the sun bigger", "add a boat", "make it night"), change only what was asked and keep the rest of the painting. Look at the current canvas image to see what is already there and where.
- If an instruction is unclear, make a reasonable artistic choice.`);

  const minStepCount = minSteps(c);
  const budget = [
    `- At most ${maxStrokes} strokes per \`paint\` call; extra strokes are ignored.`,
    `- You get up to ${maxSteps} \`paint\` call${maxSteps === 1 ? "" : "s"} (steps) per instruction${
      minStepCount > 1 ? `, and you will get at least ${minStepCount}` : ""
    }. After each call the strokes are painted and, if you set \`done: false\`, you receive the updated canvas as the result of your call (your earlier calls stay in the conversation) and can continue or correct.`,
  ];
  if (maxSteps > 1 && c.STEP_PHASES) {
    budget.push(
      `- Work in phases, from the big picture to the details: ${phaseOutline(maxSteps)}. Each step's text names its phase. The phases are for a new painting or a large change; for a small change to an existing painting, just make the change and check it in the next step.`,
      "- Plan as you go. In step 1, plan what this step paints and outline roughly what each later phase will do. The outline is a draft, not a commitment: after every step, look at the result and rewrite the plan for the steps that are left, based on what worked and what did not.",
    );
  } else if (maxSteps > 1) {
    budget.push(
      "- Work in passes and plan as you go. In step 1, plan what this step paints and outline roughly what the later steps will do. The outline is a draft, not a commitment: after every step, look at the result and rewrite the plan for the steps that are left, based on what worked and what did not.",
    );
  }
  if (maxSteps > 1) {
    budget.push(
      "- In every step after the first, review the canvas before you paint: find the concrete flaws, update the plan, then fix those flaws and continue the work. Keep what already works.",
    );
  }
  budget.push(
    minStepCount > 1
      ? `- \`done: true\` counts from step ${minStepCount} on; set it when the instruction is fulfilled and no serious flaw is left. Before step ${minStepCount} it only counts in a step that paints no strokes because nothing needs changing. In the last step you must finish.`
      : "- Set `done: true` when the instruction is fulfilled. Set `done: false` if more work is needed, or after a first step that painted a new scene or several parts, so you can review the result. In the last step you must finish.",
  );
  if (c.DRAFT_STEP) {
    budget.push(
      `- Before step 1 of an instruction you first paint a quick study (up to ${c.DRAFT_MAX_STROKES} strokes) on a scratch copy of the canvas. You see the result, then it is thrown away and the real canvas is unchanged. The study is not a step and does not count towards the budget: use it to learn how your strokes really look before you paint for real.`,
    );
  }
  sections.push(`# Budget and steps\n\n${budget.join("\n")}`);

  if (c.PLAN_FIELD) {
    sections.push(`# Plan

Fill the \`plan\` field first with a short composition plan: what you will paint in this call, with rough coordinates, sizes and colors${
      maxSteps > 1 ? ", and a rough outline of the steps after it (updated in every step)" : ""
    }. Keep it brief. Then list the strokes.`);
  }

  return sections.join("\n\n");
}

/**
 * The painting block, sent as a second system block after the base prompt
 * (its own cache breakpoint): the artist (how the picture should look, how it
 * draws people and animals if it has figure guidance) joined with the medium
 * (how the marks are made). The medium is the person's choice, else the
 * artist's own. Only what applies to this pair is sent.
 */
export function buildPaintingPrompt(style: StylePersona, chosenMedium?: Medium): string {
  const { medium, own, texture } = paintingMaterials(style, chosenMedium);
  const sections: string[] = [];

  const vision = style.vision.trim() || "No particular style: a balanced, well-composed picture that follows the general tips above.";
  const ownNotes = own && style.own?.notes ? `\n\nIn ${medium}, this artist also works like this:\n${style.own.notes.trim()}` : "";
  sections.push(`# Artist: ${style.name}

The person chose this artist. The artist decides what the picture looks like: composition, palette, light, mood, level of detail and use of space. Follow these preferences for everything you paint; where they conflict with the general tips above, the artist wins (the stroke format and the rules about coordinates, budget and steps still apply).

${vision}${ownNotes}${style.figures ? `\n\n## People and animals\n\n${FIGURE_GUIDANCE[style.figures]}` : ""}`);

  const texts = texture !== undefined ? ` (texture ${texture})` : "";
  const which =
    chosenMedium === undefined
      ? `This artist works in ${medium}${texts}. Strokes without their own \`medium\` use it unless the \`paint\` call sets one.`
      : `The person chose ${medium}${texts} for this painting${own ? "" : ` (this artist usually works in ${style.defaultMedium})`}. Every stroke without its own \`medium\` is painted in ${medium}, whatever the \`paint\` call sets.`;
  sections.push(`# Medium: ${medium}

${which}

${MEDIUM_GUIDES[medium].guidance.trim()}`);

  // In its own medium the artist's text was written for it, so the rule for
  // joining the two is only needed when the person chose another medium.
  // The artist and medium are fixed for the whole picture (the client locks
  // them once something is painted), so nothing on the canvas is in another style.
  if (!own) {
    sections.push(`# Artist and medium together

The artist decides what to paint and how it should look; the medium decides how the marks are made: stroke widths, opacity, hardness, layering order, and how to fix and erase. Where the artist's text gives stroke values or an order that do not suit ${medium}, keep the artist's intent and reach it with ${medium}'s technique. Keep the artist's palette as far as ${medium} allows, as its guide says.`);
  }

  return sections.join("\n\n");
}

/** Most stroke notes listed in one step's text; the rest are counted. */
export const MAX_STROKE_WARNINGS = 12;

/**
 * The notes from sanitizing a call's strokes (dropped, ignored or clamped
 * input), as a short block for the tool result; "" when there are none.
 */
export function formatStrokeWarnings(warnings: readonly string[] | undefined): string {
  if (!warnings?.length) return "";
  const shown = warnings.slice(0, MAX_STROKE_WARNINGS).map((w) => `- ${w}`);
  const more = warnings.length - shown.length;
  if (more > 0) shown.push(`- … and ${more} more`);
  return ["Problems with the strokes of your call above (fix the way you write them from now on):", ...shown].join("\n");
}

/**
 * The text that follows the canvas image of a step: in the first user message
 * of a conversation, or in the tool result that answers Claude's previous
 * `paint` call (`afterOwnCall`). It must depend only on its arguments, so the
 * same step gets the same text in every later request of the conversation.
 */
export function buildInstructionText(args: {
  instruction: string;
  step: number;
  maxSteps: number;
  /** Steps before `done: true` counts (1 = no minimum). */
  minSteps?: number;
  totalStrokesSoFar: number;
  /** Whether the `paint` tool has a `plan` field to write the review into. */
  planField?: boolean;
  /** Give each step a phase (STEP_PHASES). */
  phases?: boolean;
  /** The text answers Claude's own previous `paint` call (shown above it). */
  afterOwnCall?: boolean;
  /** That previous call was cut off at the output token limit. */
  cutOff?: boolean;
  /** Notes from sanitizing that previous call's strokes (see formatStrokeWarnings). */
  warnings?: string[];
  /** Step 1 right after the draft (study): the text follows the draft's tool result. */
  afterDraft?: boolean;
}): string {
  const { instruction, step, maxSteps, totalStrokesSoFar, planField, afterOwnCall, cutOff } = args;
  const minSteps = Math.min(args.minSteps ?? 1, maxSteps);
  const strokes = `${totalStrokesSoFar} stroke${totalStrokesSoFar === 1 ? "" : "s"}`;
  const left = maxSteps - step;
  const stepsLeft = `${left} more step${left === 1 ? "" : "s"} at most after this one`;
  const phase = args.phases ? stepPhase(step, maxSteps) : undefined;
  const lines: string[] = [];
  if (step <= 1) {
    if (args.afterDraft) {
      lines.push(
        `Now paint for real. This is step 1 of at most ${maxSteps}, on the real canvas: the study did not change it, it is still as in the first image of this conversation.`,
      );
      lines.push(
        planField
          ? 'Start the `plan` field with what the study taught you ("Study: ..."): which marks to keep, and what to do differently (widths, softness, opacity, texture, order, composition). Then plan this step. Do not copy the study\'s flaws.'
          : "Use what the study taught you: keep the marks that worked and do differently what did not. Do not copy the study's flaws.",
      );
    } else {
      lines.push(`Current instruction: ${instruction}`);
      lines.push("");
      lines.push(`This is step 1 of at most ${maxSteps}. The image above is the current canvas.`);
    }
    if (phase) {
      lines.push(PHASE_TEXT[phase]);
      lines.push(
        "Plan this step, and outline roughly what each later phase will do; you will revise that outline after each step. For a small change to an existing painting, skip the phases and just make the change.",
      );
      if (minSteps <= 1) lines.push("Unless the change is small, set done: false at the end of this step so you can review the result.");
    } else if (minSteps > 1) {
      lines.push(
        `You will see the result and continue for at least ${minSteps} steps, so treat this step as the first pass, not the whole painting. Plan this step, and outline roughly what the later steps will do; you will revise that outline after each step.`,
      );
    } else if (maxSteps > 1) {
      lines.push(
        "Unless the change is small, set done: false at the end of this step so you can review the result in the next step. If you will continue, outline roughly what the later steps will do; you will revise that outline after each step.",
      );
    }
  } else {
    if (afterOwnCall) {
      lines.push(
        `Your strokes from the call above are painted. The image above is the canvas now, after ${strokes} for this instruction. This is step ${step} of at most ${maxSteps}.`,
      );
      if (cutOff) {
        lines.push(
          "Your call above was cut off at the output token limit: only the strokes that arrived complete were painted, so its last strokes are missing. Use fewer, larger strokes from now on.",
        );
      }
      const notes = formatStrokeWarnings(args.warnings);
      if (notes) lines.push(notes);
    } else {
      lines.push(`Current instruction (continuing): ${instruction}`);
      lines.push("");
      lines.push(
        `This is step ${step} of at most ${maxSteps}. The image above is the current state after your previous ${strokes} for this instruction.`,
      );
    }
    if (phase) lines.push(PHASE_TEXT[phase]);
    lines.push("");
    lines.push(
      afterOwnCall
        ? "Review first. Look at the image as a critic, compare it with the instruction and with your plan above, and list the concrete flaws, worst first:"
        : "Review first. Look at the image as a critic, compare it with the instruction and list the concrete flaws, worst first:",
    );
    lines.push(
      "- parts of the instruction that are missing or do not read clearly (the subject, the mood, the light);",
      "- marks that do not read as what they should be (snow that looks like sticks, a cloud that looks like a blob, a roof that looks flat);",
      "- stiff, symmetric, mirrored or evenly repeated forms;",
      "- visible seams, gaps, streaks, dry-brush tails, ragged or stair-stepped edges, stray or floating marks;",
      "- wrong placement, size, proportion or overlap order;",
      "- flat light, weak contrast or no clear focal point.",
    );
    if (left > 0) {
      lines.push(
        `Then update your plan from what you see: what worked, what did not, and what is left. Change the outline from the earlier steps where the result calls for it; it is a draft, not a commitment. You have ${stepsLeft}.`,
      );
    }
    lines.push(
      planField
        ? left > 0
          ? 'Write it in the `plan` field: the review ("Review: ..."), the updated plan for the steps that are left ("Plan: ..."), then what this step paints, including the fix for each flaw ("Now: ...").'
          : 'Write it in the `plan` field: the review ("Review: ..."), then what this step paints, including the fix for each flaw ("Now: ...").'
        : "Decide what this step paints, including the fix for each flaw, before you list the strokes.",
    );
    lines.push(
      "Then fix those flaws, worst first, and continue the work. Keep what already works: repaint an area only where it is wrong.",
    );
    if (afterOwnCall && left > 0) {
      lines.push(
        "If a flaw from your previous review is still there, your patch did not work: cover that part with opaque paint in the colour, medium and stroke direction of the area around it (or erase it) and paint the form again from scratch.",
      );
    }
    if (left === 1 && !phase) {
      lines.push(
        "Only one more step can check this one. Add no new elements and no new kinds of marks now: finish the corrections so the last step only needs small touches.",
      );
    } else if (left === 0 && phase !== "detailsLast") {
      lines.push(
        "Nothing will review this step. Make only small, safe corrections, add no new elements or new kinds of marks, and leave a flaw rather than risk a fix you cannot check.",
      );
    }
    lines.push(
      step < minSteps
        ? `done: true counts from step ${minSteps} on. Before that it only counts if you paint no strokes because nothing needs changing.`
        : "Set done: true when no serious flaw is left.",
    );
  }
  if (step >= maxSteps) lines.push("This is the last step: finish the painting and set done: true.");
  return lines.join("\n");
}

/**
 * The text of the draft (study) call, after the canvas image in the first
 * user message (DRAFT_STEP). Depends only on its arguments, like
 * buildInstructionText, so later requests rebuild it byte for byte.
 */
export function buildDraftText(args: { instruction: string; maxStrokes: number; planField?: boolean }): string {
  return [
    `Current instruction: ${args.instruction}`,
    "",
    "Before you paint, make a quick study. This call paints on a scratch copy of the canvas above, not on the real canvas: you will see the result, and then it is thrown away.",
    `Use it to find out how your strokes really look in this picture, with this artist, medium and paper: lay in the whole composition at its final size and place, with the main colour masses and light, and use the kinds of marks you plan to use for the painting (backgrounds, forms, textures, edges). Up to ${args.maxStrokes} strokes; do not polish it.`,
    args.planField
      ? "In the `plan` field, write the composition and what you want to try out."
      : "Decide the composition and what you want to try out before you list the strokes.",
    "`done` is ignored for the study.",
  ].join("\n");
}

/**
 * The text in the tool result that shows Claude its draft (the image before
 * it); step 1's text (afterDraft) follows it.
 */
export function buildAfterDraftText(args: { cutOff?: boolean; warnings?: string[]; /** "sheet" for a master. */ surface?: string }): string {
  const lines = [
    `The image above is your study, painted on a scratch copy of the ${args.surface ?? "canvas"}. It is now thrown away.`,
    "Look at it as a critic before you paint for real: which marks read as you intended and which do not (how wide, soft, opaque, textured and dense the strokes came out compared with what you expected), and whether the composition, sizes and colours work.",
  ];
  if (args.cutOff) lines.push("Your study was cut off at the output token limit: its last strokes are missing. Use fewer, larger strokes.");
  const notes = formatStrokeWarnings(args.warnings);
  if (notes) lines.push(notes);
  return lines.join("\n");
}

/** The per-request text listing earlier instructions (as text only). */
export function buildHistoryText(previous: string[]): string {
  if (previous.length === 0) return "Previous instructions: none.";
  return ["Previous instructions, oldest first (already painted; shown for context only):", ...previous.map((p, i) => `${i + 1}. ${p}`)].join("\n");
}
