import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { findMaster, findStyle, MASTERS, MEDIA, PAPERS, STYLES, type Master } from "@vanbot/shared";
import type { ServerConfig } from "../config.js";
import { buildMasterStepText, buildMasterSystemPrompt, masterStrokeSchema } from "../master-prompt.js";
import { buildPaintTool } from "../paint-tool.js";
import { buildHistoryText, buildInstructionText, buildPaintingPrompt, buildSystemPrompt, formatStrokeWarnings, minSteps } from "../prompt.js";
import { createRunLog, newRunId } from "../runlog.js";
import type { Studio } from "./studio.js";

/** Read before the VanBot guide: how the API-oriented prompt maps onto these tools. */
const ADAPTER_NOTE = `# Working through the VanBot tools

You are painting for the person in this chat through the VanBot tools. The guide below was written for VanBot's own app, where you only ever call \`paint\`; here it applies as follows:
- For each painting instruction, call \`begin_instruction\` with the person's words, then paint it with \`paint\` calls, one step per call, following the guide and the text each tool result gives you.
- Keep calling \`paint\` without stopping to ask the person until a \`paint\` result says the instruction is finished. Do not describe your strokes in chat; the plan field is where your thinking goes.
- When an instruction is finished, reply in one or two short sentences, and wait for the next instruction.
- The person watches the canvas live in their browser.`;

/** Read before a master's guide. */
/**
 * MASTER_VOICE through MCP: the review and full levels apply; a remark does
 * not, because the client keeps the call in its own context (nothing to strip).
 */
const mcpVoice = (c: ServerConfig) => (c.MASTER_VOICE === "remark" ? "off" : c.MASTER_VOICE);

const MASTER_ADAPTER_NOTE = (m: Master) => `# Working through the VanBot tools

You are painting for the person in this chat through the VanBot tools, as the master ${m.name}. The guide below was written for VanBot's own app, where you only ever call \`paint\`; here it applies as follows:
- The person gives only a subject. Call \`begin_instruction\` with the subject in their words, then paint the sheet with \`paint\` calls, one step per call, following the guide and the text each tool result gives you. Your strokes use \`brush\` and \`tone\` (the other stroke fields of the \`paint\` tool are not for masters and are ignored).
- Keep calling \`paint\` without stopping to ask the person until a \`paint\` result says the sheet is finished. Do not describe your strokes in chat; the plan field is where your thinking goes.
- A master paints one subject per sheet and does not retouch it. When the sheet is finished, reply in one or two short sentences. If the person then asks for a change, explain that ${m.name} does not retouch a sheet, and offer a new sheet (\`new_picture\` with style "${m.id}", then the subject again, perhaps with their wish in it).
- The person watches the canvas live in their browser.`;

/** Artist, medium and paper ids for a new picture; undefined = the default. */
interface Choice {
  style?: string;
  medium?: string;
  paper?: string;
}

/** Form values for "use the default" (elicitation enums cannot be empty or null). */
const OWN = "own";
const DEFAULT_PAPER_ID = "default";
/** The person may take a while to choose: the SDK's default request timeout is 60 s. */
const ASK_TIMEOUT_MS = 10 * 60_000;

/**
 * Asks the person for the artist, medium and paper in a form (MCP
 * elicitation), prefilled with what Claude already passed. Declining keeps
 * those values (defaults for the rest); "cancel" means no new picture.
 */
async function askForMaterials(server: Server, c: ServerConfig, given: Choice): Promise<Choice | "cancel"> {
  try {
    const res = await server.elicitInput(
      {
        mode: "form",
        message: "New VanBot picture: choose the artist, the medium and the paper. A Master brings its own medium and paper.",
        requestedSchema: {
          type: "object",
          properties: {
            style: {
              type: "string",
              title: "Artist",
              oneOf: [
                ...STYLES.map((s) => ({ const: s.id, title: `${s.name}: ${s.description}` })),
                ...MASTERS.map((m) => ({ const: m.id, title: `Master ${m.name}: ${m.description} (sets its own medium and paper)` })),
              ],
              default: (findStyle(given.style) ?? findMaster(given.style))?.id ?? c.DEFAULT_STYLE,
            },
            medium: {
              type: "string",
              title: "Medium",
              oneOf: [{ const: OWN, title: "The artist's own" }, ...MEDIA.map((m) => ({ const: m, title: m }))],
              default: given.medium && (MEDIA as readonly string[]).includes(given.medium) ? given.medium : OWN,
            },
            paper: {
              type: "string",
              title: "Paper",
              oneOf: [{ const: DEFAULT_PAPER_ID, title: "Default" }, ...PAPERS.map((p) => ({ const: p, title: p }))],
              default: given.paper && (PAPERS as readonly string[]).includes(given.paper) ? given.paper : DEFAULT_PAPER_ID,
            },
          },
          required: ["style", "medium", "paper"],
        },
      },
      { timeout: ASK_TIMEOUT_MS },
    );
    if (res.action === "cancel") return "cancel";
    if (res.action !== "accept" || !res.content) return given;
    const pick = (v: unknown, none: string) => (typeof v === "string" && v !== none ? v : undefined);
    return {
      style: pick(res.content.style, ""),
      medium: pick(res.content.medium, OWN),
      paper: pick(res.content.paper, DEFAULT_PAPER_ID),
    };
  } catch (err) {
    // The app said it supports forms but the request failed (or timed out): paint with what we have.
    console.error(`[mcp] asking for artist/medium/paper failed: ${(err as Error).message}`);
    return given;
  }
}

const text = (t: string) => ({ type: "text" as const, text: t });
const image = (png: Buffer) => ({ type: "image" as const, data: png.toString("base64"), mimeType: "image/png" });
const fail = (t: string): CallToolResult => ({ content: [text(t)], isError: true });

export function createMcpServer(config: ServerConfig, studio: Studio, liveUrl: string | undefined): Server {
  // The MCP studio sanitizes full-format strokes only (the compact format is for the web app's own calls).
  const c: ServerConfig = { ...config, STROKE_FORMAT: "full" };
  const paintTool = buildPaintTool(c);
  // One paint tool for artists and masters: a master's strokes name a brush and a tone.
  const strokeSchema = (paintTool.input_schema.properties as { strokes: { items: { properties: Record<string, unknown>; description?: string } } }).strokes.items;
  const masterStrokes = MASTERS.map(masterStrokeSchema);
  for (const key of ["brush", "tone", "dry"] as const) {
    const found = masterStrokes.find((s) => s.properties[key])?.properties[key] as Record<string, unknown> | undefined;
    if (!found) continue;
    const prop = { ...found };
    if (key !== "dry") prop.enum = [...new Set(MASTERS.flatMap((m) => (key === "brush" ? m.brushes : m.tones).map((x) => x.id)))];
    prop.description = key === "dry" ? `Masters only, brushes that can go dry: ${MASTERS.filter((m) => m.dryNote).map((m) => `${m.name}: ${m.dryNote}`).join("; ")}.` : `Masters only: ${String(prop.description)}`;
    strokeSchema.properties[key] = prop;
  }
  strokeSchema.description = "A brush stroke. When a master paints, a stroke has brush, tone, width, widthEnd, start, segments, angle, dry and wet; the other fields are for artists.";
  // Never forced: an MCP client cannot force a tool call.
  const systemPrompt = buildSystemPrompt(c, { toolForced: false });
  /** Whether new_picture has handed out the guide since this process started. */
  let guideGiven = false;

  const tools: Tool[] = [
    {
      name: "new_picture",
      description:
        "Start a new, empty picture and get the painting guide for the chosen artist and medium. Call it first, and again whenever the person wants a new picture or another artist, medium or paper (that clears the canvas). Pass only what the person asked for: if they named no artist, omit style, and VanBot asks them in a form for the artist, medium and paper (where the app supports that; otherwise it uses the defaults). Read the whole guide before painting.",
      inputSchema: {
        type: "object",
        properties: {
          style: {
            type: "string",
            enum: [...STYLES.map((s) => s.id), ...MASTERS.map((m) => m.id)],
            description: `Artist persona: ${STYLES.map((s) => `${s.id} (${s.description})`).join("; ")}. Default ${c.DEFAULT_STYLE}. Or a master, who sets its own medium and paper and paints one subject per sheet: ${MASTERS.map((m) => `${m.id} (${m.name}: ${m.description})`).join("; ")}.`,
          },
          medium: { type: "string", enum: [...MEDIA], description: "Paint medium if the person asked for one; omit for the artist's own." },
          paper: { type: "string", enum: [...PAPERS], description: "Paper texture if the person asked for one; omit for the default." },
        },
      },
    },
    {
      name: "begin_instruction",
      description:
        "Start painting one instruction from the person (e.g. \"paint a sunset over the sea\", \"make the sun bigger\") on the current picture. Returns the canvas and the text for step 1; then paint with `paint`.",
      inputSchema: {
        type: "object",
        properties: { instruction: { type: "string", description: "The person's instruction, in their words." } },
        required: ["instruction"],
      },
    },
    {
      name: "paint",
      description:
        "Paint brush strokes onto the canvas: one step of the current instruction. The result shows the updated canvas and what to do next, or says the instruction is finished.",
      inputSchema: paintTool.input_schema as Tool["inputSchema"],
    },
    {
      name: "get_canvas",
      description: "Look at the current canvas.",
      inputSchema: {
        type: "object",
        properties: { grid: { type: "boolean", description: "Draw the labelled 100 px coordinate grid on it (default true)." } },
      },
    },
    {
      name: "undo",
      description: "Remove the last `paint` call's strokes (only when the person asks for it).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "save_picture",
      description: "Save the canvas as PNG plus the strokes as JSON on the person's computer.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", description: "Short file name without extension; default a timestamp." } },
      },
    },
  ];

  const handlers: Record<string, (args: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>> = {
    async new_picture(args) {
      let chosen: Choice = {
        style: typeof args.style === "string" ? args.style : undefined,
        medium: typeof args.medium === "string" ? args.medium : undefined,
        paper: typeof args.paper === "string" ? args.paper : undefined,
      };
      // No artist from the person: ask them in a form, if the app can show one.
      if (!chosen.style && server.getClientCapabilities()?.elicitation) {
        const asked = await askForMaterials(server, c, chosen);
        if (asked === "cancel") {
          return { content: [text("The person cancelled the new picture; the canvas is unchanged. Ask them what they would like instead.")] };
        }
        chosen = asked;
      }
      const master = findMaster(chosen.style);
      if (master) {
        studio.newPicture(master);
        guideGiven = true;
        const guide = [MASTER_ADAPTER_NOTE(master), buildMasterSystemPrompt(c, master, { toolForced: false, voice: mcpVoice(c) })].join("\n\n");
        return {
          content: [
            text(
              `New ${studio.width}×${studio.height} sheet for the master ${master.name} (${master.medium} on ${master.paper} paper). Ask the person for the subject if they have not named one.${liveUrl ? ` Live view: ${liveUrl}` : ""}\n\n${guide}`,
            ),
          ],
        };
      }
      const style = findStyle(chosen.style) ?? findStyle(c.DEFAULT_STYLE)!;
      studio.newPicture(style, chosen.medium, chosen.paper);
      guideGiven = true;
      const info = studio.info();
      const guide = [ADAPTER_NOTE, systemPrompt, buildPaintingPrompt(style, studio.chosenMedium)].filter(Boolean).join("\n\n");
      return {
        content: [
          text(
            `New ${info.width}×${info.height} picture: artist ${style.name}, medium ${info.medium}${info.paper ? `, paper ${info.paper}` : ""}.${liveUrl ? ` Live view: ${liveUrl}` : ""}\n\n${guide}`,
          ),
        ],
      };
    },

    begin_instruction(args) {
      if (!guideGiven) return fail("Call new_picture first: it sets up the picture and gives you the painting guide.");
      const instruction = typeof args.instruction === "string" ? args.instruction.trim() : "";
      if (!instruction) return fail("instruction is empty.");
      const master = studio.master;
      if (master && studio.instructions.length > 0) {
        return fail(
          `${master.name} paints one subject per sheet and does not retouch it. Tell the person, and offer a new sheet: new_picture with style "${master.id}", then begin_instruction with the subject.`,
        );
      }
      const previous = [...studio.instructions];
      studio.beginInstruction(instruction);
      if (master) {
        return {
          content: [
            image(studio.png(c.GRID_OVERLAY)),
            text(buildMasterStepText(master, { subject: instruction, step: 1, maxSteps: c.MAX_STEPS_PER_INSTRUCTION, totalStrokesSoFar: 0, planField: c.PLAN_FIELD, voice: mcpVoice(c) })),
          ],
        };
      }
      return {
        content: [
          text(buildHistoryText(previous)),
          image(studio.png(c.GRID_OVERLAY)),
          text(
            buildInstructionText({
              instruction,
              step: 1,
              maxSteps: studio.maxSteps,
              minSteps: minSteps(c),
              totalStrokesSoFar: 0,
              planField: c.PLAN_FIELD,
              phases: c.STEP_PHASES,
            }),
          ),
        ],
      };
    },

    paint(args) {
      if (!studio.instruction) return fail("Call begin_instruction with the person's instruction first.");
      const master = studio.master;
      if (master && studio.finished) return fail(`The sheet is finished: ${master.name} does not retouch it. Offer the person a new sheet.`);
      const maxSteps = studio.maxSteps;
      const minStepCount = master ? Math.min(master.minSteps, maxSteps) : minSteps(c);
      const step = Math.min(studio.step, maxSteps);
      const { call, painted: n, dropped, truncated, warnings } = studio.paint(args);
      console.error(
        `[mcp paint] step ${step}/${maxSteps} strokes=${n}${dropped ? ` dropped=${dropped}` : ""}${truncated ? ` truncated=${truncated}` : ""} done=${String(args.done)}`,
      );
      if (call.plan) console.error(`[mcp paint] plan: ${call.plan}`);
      if (warnings.length) console.error(`[mcp paint] stroke notes:\n  ${warnings.join("\n  ")}`);

      // Same rules as the API server: missing done = finished; done counts
      // from MIN_STEPS_PER_INSTRUCTION on unless the step painted nothing;
      // the last step always finishes.
      let done = args.done !== false;
      if (done && step < minStepCount && n > 0) done = false;
      if (step >= maxSteps) done = true;
      if (done) {
        studio.finishInstruction();
        return {
          content: [
            text(
              [
                master
                  ? `${n} stroke${n === 1 ? "" : "s"} painted. The sheet is finished (${step} step${step === 1 ? "" : "s"}). Tell the person in a sentence or two. For another subject or a change, a new sheet (new_picture) is needed.`
                  : `${n} stroke${n === 1 ? "" : "s"} painted. The instruction is finished (${step} step${step === 1 ? "" : "s"}, ${studio.instructionStrokes} strokes). Tell the person in a sentence or two, then wait for their next instruction.`,
                formatStrokeWarnings(warnings),
              ]
                .filter(Boolean)
                .join("\n\n"),
            ),
          ],
        };
      }
      return {
        content: [
          image(studio.png(c.GRID_OVERLAY)),
          text(
            master
              ? buildMasterStepText(master, { subject: studio.instruction, step: step + 1, maxSteps: c.MAX_STEPS_PER_INSTRUCTION, totalStrokesSoFar: studio.instructionStrokes, planField: c.PLAN_FIELD, voice: mcpVoice(c), afterOwnCall: true, warnings })
              : buildInstructionText({
              instruction: studio.instruction,
              step: step + 1,
              maxSteps,
              minSteps: minSteps(c),
              totalStrokesSoFar: studio.instructionStrokes,
              planField: c.PLAN_FIELD,
              phases: c.STEP_PHASES,
              afterOwnCall: true,
              warnings,
            }),
          ),
        ],
      };
    },

    get_canvas(args) {
      return { content: [image(studio.png(args.grid !== false))] };
    },

    undo() {
      if (!studio.undo()) return fail("Nothing to undo.");
      return { content: [text("The last paint call was removed. The canvas now:"), image(studio.png(c.GRID_OVERLAY))] };
    },

    save_picture(args) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const name = (typeof args.name === "string" ? args.name : "").replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "").slice(0, 80) || `vanbot-${stamp}`;
      mkdirSync(c.MCP_OUTPUT_DIR, { recursive: true });
      const png = join(c.MCP_OUTPUT_DIR, `${name}.png`);
      const json = join(c.MCP_OUTPUT_DIR, `${name}.json`);
      writeFileSync(png, studio.png(false));
      const info = studio.info();
      writeFileSync(
        json,
        JSON.stringify(
          {
            style: info.style,
            medium: info.medium,
            paper: info.paper,
            width: info.width,
            height: info.height,
            background: info.background,
            instructions: studio.instructions,
            calls: studio.calls,
          },
          null,
          1,
        ),
      );
      return { content: [text(`Saved ${png} and ${json}.`)] };
    },
  };

  const server = new Server({ name: "vanbot", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const handler = handlers[req.params.name];
    if (!handler) return fail(`Unknown tool ${req.params.name}`);
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    const t0 = Date.now();
    const step = studio.step;
    let result: CallToolResult;
    try {
      result = await handler(args);
    } catch (err) {
      console.error(`[mcp] ${req.params.name} failed:`, err);
      result = fail(`${req.params.name} failed: ${(err as Error).message}`);
    }
    logCall(req.params.name, args, result, Date.now() - t0, step);
    return result;
  });

  // Run log (RUN_LOG=true): every tool call of this process in mcp-<stamp>.jsonl,
  // with what Claude got back (long texts such as the guide stored once, images as files).
  const runLog = createRunLog(c);
  const session = newRunId("mcp-");
  let callNo = 0;
  let picture = 0;
  function logCall(tool: string, args: Record<string, unknown>, result: CallToolResult, durationMs: number, step: number) {
    if (!runLog.enabled) return;
    const n = ++callNo;
    if (n === 1) {
      runLog.append(session, {
        type: "session",
        session,
        client: server.getClientVersion(),
        config: {
          canvas: [c.CANVAS_WIDTH, c.CANVAS_HEIGHT],
          maxStrokes: c.MAX_STROKES_PER_STEP,
          steps: [minSteps(c), c.MAX_STEPS_PER_INSTRUCTION],
          gridOverlay: c.GRID_OVERLAY,
          planField: c.PLAN_FIELD,
          stepPhases: c.STEP_PHASES,
        },
        tools: runLog.text(JSON.stringify(tools, null, 1)),
      });
    }
    if (tool === "new_picture" && !result.isError) picture++;
    const info = studio.info();
    const content = result.content.map((b, i) => {
      if (b.type === "text") return b.text.length > 1500 ? { text: runLog.text(b.text) } : { text: b.text };
      if (b.type === "image") return { image: runLog.png(`${session}/call-${n}${i ? `-${i}` : ""}.png`, b.data) };
      return { type: b.type };
    });
    runLog.append(session, {
      type: "call",
      n,
      tool,
      durationMs,
      picture,
      style: info.style,
      medium: info.medium,
      paper: info.paper,
      instruction: studio.instruction,
      instructionNo: info.instructions.length,
      /** For paint: the step this call painted; 0 = no instruction yet. */
      step,
      finished: info.finished,
      args,
      ...(result.isError ? { isError: true } : {}),
      content,
    });
  }
  return server;
}
