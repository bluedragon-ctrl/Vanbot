import { timingSafeEqual } from "node:crypto";
import { relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { PaintRequestSchema, type ApiError, type PaintResponse } from "@vanbot/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createPainter, PaintError } from "./claude.js";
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
      maxSize: 25 * 1024 * 1024,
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
      console.log(`[paint] "${req.instruction.slice(0, 120)}" step ${req.step} style ${req.style ?? "default"}${req.medium ? ` medium ${req.medium}` : ""}${req.paper ? ` paper ${req.paper}` : ""} (previous instructions: ${req.previousInstructions.length})`);
      try {
        const result = await painter.paint(
          {
            instruction: req.instruction,
            previousInstructions: req.previousInstructions,
            imageBase64: image,
            step: req.step,
            totalStrokesSoFar: req.totalStrokesSoFar,
            style: req.style,
            medium: req.medium,
            paper: req.paper,
          },
          ctx.req.raw.signal,
        );
        return ctx.json<PaintResponse>(result);
      } catch (err) {
        const e = err instanceof PaintError ? err : new PaintError("Internal server error", 500);
        if (e.status !== 499) console.error(`[paint] error: ${e.message}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return ctx.json<ApiError>({ error: e.message }, e.status as any);
      }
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
