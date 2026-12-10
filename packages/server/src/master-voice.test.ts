import { describe, expect, it } from "vitest";
import { findMaster, MASTERS } from "@vanbot/shared";
import { buildMessages, withoutRemark } from "./claude.js";
import { config, type ServerConfig } from "./config.js";
import { buildMasterDraftText, buildMasterPaintTool, buildMasterStepText, buildMasterSystemPrompt, DEFAULT_CORRECTION, masterVoice, REVIEW_RULES } from "./master-prompt.js";

const botc = findMaster("botc")!;
const cfg = (over: Partial<ServerConfig> = {}): ServerConfig => ({ ...config, PLAN_FIELD: true, MASTER_VOICE: "off", ...over });
const props = (c: ServerConfig) => Object.keys((buildMasterPaintTool(c, botc, c.MASTER_VOICE).input_schema as { properties: object }).properties);
const step2 = (voice: ServerConfig["MASTER_VOICE"]) =>
  buildMasterStepText(botc, { subject: "plum", step: 2, maxSteps: 3, totalStrokesSoFar: 10, planField: true, voice, afterOwnCall: true });

describe("MASTER_VOICE", () => {
  it("every master has a voice with an example review", () => {
    for (const m of MASTERS) {
      expect(m.voice?.terms.length).toBeGreaterThan(3);
      expect(m.voice?.example).toMatch(/^Review: /);
    }
  });

  it("off leaves the prompt and the tool as they were", () => {
    const c = cfg();
    expect(buildMasterSystemPrompt(c, botc, { toolForced: true, voice: "off" })).toBe(buildMasterSystemPrompt(c, botc, { toolForced: true }));
    expect(buildMasterSystemPrompt(c, botc, { toolForced: true })).not.toContain("Your voice");
    expect(props(c)).toEqual(["plan", "strokes", "done"]);
    expect(step2("off")).toBe(buildMasterStepText(botc, { subject: "plum", step: 2, maxSteps: 3, totalStrokesSoFar: 10, planField: true, afterOwnCall: true }));
  });

  it("remark adds a field after the strokes and leaves the plan's instructions alone", () => {
    const c = cfg({ MASTER_VOICE: "remark" });
    expect(props(c)).toEqual(["plan", "strokes", "remark", "done"]);
    const system = buildMasterSystemPrompt(c, botc, { toolForced: true, voice: "remark" });
    expect(system).toContain("# Your remark");
    expect(system).not.toContain("# Your voice");
    expect(step2("remark")).toContain('"Review: ..." then "Now: ..." (what this step adds). Then paint.');
  });

  it("review and full put the voice in the plan", () => {
    for (const level of ["review", "full"] as const) {
      const c = cfg({ MASTER_VOICE: level });
      expect(props(c)).toEqual(["plan", "strokes", "done"]);
      const system = buildMasterSystemPrompt(c, botc, { toolForced: true, voice: level });
      expect(system).toContain("# Your voice");
      expect(system).toContain(botc.voice!.example);
    }
    expect(step2("review")).toContain("the review in your own voice and Now plainly");
    expect(step2("full")).toContain("both in your own voice");
  });

  it("review keeps step 1 plain, and both levels cap the length", () => {
    const review = buildMasterSystemPrompt(cfg({ MASTER_VOICE: "review" }), botc, { toolForced: true, voice: "review" });
    expect(review).toContain("From step 2 on, write the review in your plan in this voice");
    expect(review).toContain("the review at most 60 words");
    const full = buildMasterSystemPrompt(cfg({ MASTER_VOICE: "full" }), botc, { toolForced: true, voice: "full" });
    expect(full).toContain("The outline in step 1 stays as short as a plain one");
  });

  it("a remark uses the master's remark register when it has one", () => {
    const gearspard = findMaster("gearspard")!;
    const system = buildMasterSystemPrompt(cfg({ MASTER_VOICE: "remark" }), gearspard, { toolForced: true, voice: "remark" });
    expect(system).toContain(gearspard.voice!.remark!);
    expect(system).not.toContain("impersonal");
    expect(system).toContain("not a progress report");
    const review = buildMasterSystemPrompt(cfg({ MASTER_VOICE: "review" }), gearspard, { toolForced: true, voice: "review" });
    expect(review).toContain("impersonal");
  });

  it("review and full need the plan field", () => {
    expect(masterVoice("review", botc, false)).toBe("off");
    expect(masterVoice("full", botc, false)).toBe("off");
    expect(masterVoice("remark", botc, false)).toBe("remark");
  });
});

describe("master prompt", () => {
  it("each master answers a wrong stroke its own way, and none that paints over is told not to", () => {
    for (const m of MASTERS) {
      const system = buildMasterSystemPrompt(cfg(), m, { toolForced: true });
      expect(system).toContain(`${m.correction ?? DEFAULT_CORRECTION}.`);
    }
    for (const id of ["zornik", "seurabot", "gougin", "mondroid"]) {
      expect(buildMasterSystemPrompt(cfg(), findMaster(id)!, { toolForced: true })).not.toContain("never by painting over it");
    }
  });

  it("the review rules hold with the plan field, whatever the voice", () => {
    for (const voice of ["off", "remark", "review", "full"] as const) {
      expect(buildMasterSystemPrompt(cfg({ MASTER_VOICE: voice }), botc, { toolForced: true, voice })).toContain(REVIEW_RULES);
    }
    expect(buildMasterSystemPrompt(cfg({ PLAN_FIELD: false }), botc, { toolForced: true })).not.toContain(REVIEW_RULES);
  });

  it("later steps check the plan and answer only what is wrong; the last step asks what is missing", () => {
    const s2 = step2("off");
    expect(s2).toContain("Does the sheet still follow your plan from step 1?");
    expect(s2).toContain("Answer only the questions where something is wrong.");
    expect(s2).not.toContain("What one thing is still missing");
    const last = buildMasterStepText(botc, { subject: "plum", step: 3, maxSteps: 3, totalStrokesSoFar: 30, planField: true, afterOwnCall: true });
    expect(last).toContain("What one thing is still missing");
    const noPlan = buildMasterStepText(botc, { subject: "plum", step: 2, maxSteps: 3, totalStrokesSoFar: 10, planField: false, afterOwnCall: true });
    expect(noPlan).not.toContain("your plan from step 1");
  });

  it("MAX_STEPS_PER_INSTRUCTION adds optional finishing steps after the phases", () => {
    const at = (step: number, maxSteps: number) => buildMasterStepText(botc, { subject: "plum", step, maxSteps, totalStrokesSoFar: 30, planField: true, afterOwnCall: true });
    // No more steps than phases: as before.
    expect(at(3, 3)).toContain("Step 3 of 3.");
    expect(at(3, 3)).toContain("This is the last step");
    expect(at(3, 1)).toBe(at(3, 3));
    // Five steps: the last phase may end the sheet, or go on to finishing steps.
    const last = at(3, 5);
    expect(last).toContain("Step 3 of at most 5.");
    expect(last).toContain(botc.phases[2].text);
    expect(last).toContain("up to 2 more finishing steps");
    expect(last).not.toContain("This is the last step");
    const finishing = at(4, 5);
    expect(finishing).toContain("Finishing step: all 3 phases are done");
    expect(finishing).toContain("up to 1 more finishing step.");
    expect(at(5, 5)).toContain("This is the last step");
    expect(at(2, 5)).not.toContain("finishing step");

    const system = buildMasterSystemPrompt(cfg({ MAX_STEPS_PER_INSTRUCTION: 5 }), botc, { toolForced: true });
    expect(system).toContain("A sheet takes 3 steps, one per phase, and up to 2 more finishing steps after them");
    expect(buildMasterSystemPrompt(cfg({ MAX_STEPS_PER_INSTRUCTION: 3 }), botc, { toolForced: true })).not.toContain("finishing step");
  });

  it("masters paint a study first with DRAFT_STEP", () => {
    const png = "iVBORw0KGgo=";
    const c = cfg({ DRAFT_STEP: true, MAX_STEPS_PER_INSTRUCTION: 3 });
    expect(buildMasterSystemPrompt(c, botc, { toolForced: true })).toContain("quick study");
    expect(buildMasterSystemPrompt(cfg({ DRAFT_STEP: false }), botc, { toolForced: true })).not.toContain("quick study");

    const draft = buildMessages({ instruction: "plum", style: "botc", step: 1, imageBase64: png, totalStrokesSoFar: 0, transcript: [], draft: true } as never, c, botc);
    const draftText = JSON.stringify(draft);
    expect(draftText).toContain(JSON.stringify(buildMasterDraftText(botc, { subject: "plum", maxStrokes: c.DRAFT_MAX_STROKES, planField: true })).slice(1, -1));
    expect(draftText).not.toContain("Previous instructions");

    const turn = [{ type: "tool_use", id: "t1", name: "paint", input: { plan: "p", strokes: [], done: false } }];
    const step1 = buildMessages(
      { instruction: "plum", style: "botc", step: 1, imageBase64: png, totalStrokesSoFar: 0, transcript: [{ assistant: turn, image: png, strokes: 5, cutOff: false, draft: true, draftImage: png }] } as never,
      c,
      botc,
    );
    const after = JSON.stringify(step1[2]);
    expect(after).toContain("scratch copy of the sheet");
    expect(after).toContain("Now paint for real. Step 1 of 3");
    expect(after).toContain("Study: ...");
  });

  it("the stroke schema does not push a taper", () => {
    const schema = buildMasterPaintTool(cfg(), findMaster("gearspard")!).input_schema as { properties: { strokes: { items: { properties: Record<string, { description: string }> } } } };
    expect(schema.properties.strokes.items.properties.widthEnd.description).toContain("Omit for an even line");
    expect(JSON.stringify(schema)).not.toContain("see the guide");
  });
});

describe("withoutRemark", () => {
  const turn = [
    { type: "text", text: "hi" },
    { type: "tool_use", id: "t1", name: "paint", input: { plan: "p", strokes: [], remark: "The void breathes.", done: false } },
  ];

  it("drops the remark from the paint call only", () => {
    const out = withoutRemark(turn);
    expect(out[0]).toBe(turn[0]);
    expect(out[1].input).toEqual({ plan: "p", strokes: [], done: false });
    expect((turn[1].input as Record<string, unknown>).remark).toBe("The void breathes."); // not mutated
  });

  it("is never sent back to Claude", () => {
    const png = "iVBORw0KGgo=";
    const messages = buildMessages(
      { instruction: "plum", style: "botc", step: 2, imageBase64: png, totalStrokesSoFar: 0, transcript: [{ assistant: turn, image: png, strokes: 0, cutOff: false }] } as never,
      cfg({ MASTER_VOICE: "remark" }),
      botc,
    );
    expect(JSON.stringify(messages)).not.toContain("The void breathes.");
  });
});
