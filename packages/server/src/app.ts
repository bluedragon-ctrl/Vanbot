import { timingSafeEqual } from "node:crypto";
import { relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { PaintRequestSchema, RunLogEventSchema, type ApiError, type PaintEvent, type PaintStreamItem } from "@vanbot/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { stream } from "hono/streaming";
import { createPainter, toPaintError, type PaintResult } from "./claude.js";
import { CLIENT_DIST, hasClientBuild, publicConfig, type ServerConfig } from "./config.js";

function passwordMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(c: ServerConfig, painter = createPainter(c)) {
  const app = new Hono();

  // Optional shared password on every /api request.
  app.use("/api/*", async (ctx, next) => {
    if (c.APP_PASSWORD && !passwordMatches(ctx.req.header("x-app-password") ?? "", c.APP_PASSWORD)) {
      return ctx.json<ApiError>({ error: "Password required" }, 401);
    }
    await next();
  });

  app.get("/api/config", (ctx) => ctx.json(publicConfig(c)));

  app.post(
    "/api/paint",
    bodyLimit({
      // The canvas images of earlier steps travel with every step (see StepTurn).
      maxSize: 32 * 1024 * 1024,
      onError: (ctx) => ctx.json<ApiError>({ error: "Request too large" }, 413),
    }),
    async (ctx) => {
      let body: unknown;
      try {
        body = await ctx.req.json();
      } catch {
        return ctx.json<ApiError>({ error: "Invalid JSON body" }, 400);
      }
      const parsed = PaintRequestSchema.safeParse(body);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
        return ctx.json<ApiError>({ error: `Invalid request: ${msg}` }, 400);
      }
      const req = parsed.data;
      const image = req.image.replace(/^data:image\/png;base64,/, "");
      console.log(
        `[paint] "${req.instruction.slice(0, 120)}" ${req.draft ? "draft" : `step ${req.step}`} style ${req.style ?? "default"}${req.medium ? ` medium ${req.medium}` : ""}${req.paper ? ` paper ${req.paper}` : ""} (previous instructions: ${req.previousInstructions.length}, earlier steps in conversation: ${req.transcript.length})`,
      );

      // Cancel the Claude request when the browser goes away (Stop).
      const abort = new AbortController();
      const reqSignal = ctx.req.raw.signal;
      if (reqSignal.aborted) abort.abort();
      else reqSignal.addEventListener("abort", () => abort.abort(), { once: true });

      const run = painter.paint(
        {
          instruction: req.instruction,
          previousInstructions: req.previousInstructions,
          imageBase64: image,
          step: req.step,
          totalStrokesSoFar: req.totalStrokesSoFar,
          transcript: req.transcript,
          style: req.style,
          medium: req.medium,
          paper: req.paper,
          runId: req.runId,
          pictureId: req.pictureId,
          draft: req.draft,
        },
        abort.signal,
      );

      // Errors before the first item still get a plain HTTP status.
      let next: IteratorResult<PaintStreamItem, PaintResult>;
      try {
        next = await run.next();
      } catch (err) {
        const e = toPaintError(err);
        if (e.status !== 499) console.error(`[paint] error: ${e.message}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return ctx.json<ApiError>({ error: e.message }, e.status as any);
      }

      // Then newline-delimited JSON: the plan and each stroke as Claude writes them, then the end.
      ctx.header("content-type", "application/x-ndjson; charset=utf-8");
      ctx.header("cache-control", "no-store");
      ctx.header("x-accel-buffering", "no"); // ask reverse proxies not to buffer
      return stream(ctx, async (out) => {
        out.onAbort(() => abort.abort());
        const send = (ev: PaintEvent) => out.write(JSON.stringify(ev) + "\n");
        try {
          while (!next.done) {
            await send(next.value);
            next = await run.next();
          }
          const { done, usage, turn, strokes } = next.value;
          await send({ type: "end", done, usage, strokes, turn });
        } catch (err) {
          const e = toPaintError(err);
          if (e.status === 499) return;
          console.error(`[paint] error: ${e.message}`);
          await send({ type: "error", error: e.message, status: e.status });
        }
      });
    },
  );

  // Run log: how runs ended and what the person did with them (see RunLogEventSchema).
  app.post(
    "/api/runlog",
    bodyLimit({ maxSize: 16 * 1024 * 1024, onError: (ctx) => ctx.json<ApiError>({ error: "Request too large" }, 413) }),
    async (ctx) => {
      const log = painter.runLog;
      if (!log.enabled) return ctx.body(null, 204);
      const parsed = RunLogEventSchema.safeParse(await ctx.req.json().catch(() => null));
      if (!parsed.success) return ctx.json<ApiError>({ error: "Invalid run log event" }, 400);
      const { runIds, action, image, result } = parsed.data;
      // Only runs this server logged: no new files from the client.
      for (const runId of runIds.filter((id) => log.has(id))) {
        const final = action === "end" && image && runIds.length === 1 ? log.png(`${runId}/final.png`, image) : undefined;
        log.append(runId, { type: "event", action, ...(result ? { result } : {}), ...(final ? { image: final } : {}) });
      }
      return ctx.body(null, 204);
    },
  );

  app.all("/api/*", (ctx) => ctx.json<ApiError>({ error: "Not found" }, 404));

  // Production: serve the built client from the same server.
  if (hasClientBuild()) {
    const root = relative(process.cwd(), CLIENT_DIST) || ".";
    app.use("/*", serveStatic({ root }));
  }

  return app;
}
