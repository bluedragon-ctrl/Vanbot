# VanBot

A browser chatbot that paints. You type painting instructions ("paint a sunset over the sea", "make the sun bigger", "add a boat") and Claude paints them on a canvas.

Claude does not produce SVG or images. It controls a virtual brush: each response is a list of brush strokes (color, opacity, width, tip shape, Bézier path) that the app renders with its own stamping brush engine. Claude sees the current canvas as an image and replies only with strokes. Claude's text is never shown, and only Claude paints; the user just gives instructions.

## How it works

```
browser (packages/client)                  server (packages/server)              Anthropic API
───────────────────────────                ────────────────────────              ─────────────
canvas → PNG (+ faint grid) ── POST /api/paint ─▶ system prompt (cached)
previous instructions (text)                  + previous instructions (text)
current instruction, step n                   + canvas image + instruction
earlier steps of this instruction             + earlier steps as a conversation ─▶ Claude streams
                                                (its paint calls + new canvases)     a `paint` call
animate each stroke as it arrives ◀─ NDJSON ── each complete stroke, sanitized ◀─ (eager input
                                    ◀───────── end: done, Claude's reply             streaming)
done = false? → next step with the new canvas and the reply (MIN_ to MAX_STEPS_PER_INSTRUCTION)
```

- `packages/paint` (`@vanbot/paint`): the self-contained painting engine, meant to be reusable in other projects: stroke schema (zod), sanitizing, arc-length Bézier sampling (bezier-js), the brush renderer, media effects, paper textures and seeded noise. Its public API (`src/index.ts`) is the stroke format, sanitizing, the renderer, media and papers; the effect passes (`src/effects/`), masks and noise are internal. It uses no DOM globals and knows nothing about Claude or the app: the renderer takes a 2D context and a canvas factory, so it also runs in Node with `@napi-rs/canvas` or `skia-canvas`.
- `packages/shared`: app code shared by server and client: API types, artist personas, figure guidance and the streaming JSON scanner. It re-exports `@vanbot/paint`, so the app imports everything from `@vanbot/shared`.
- `packages/server`: Node + Hono + `@anthropic-ai/sdk`. It is stateless; the client holds all state.
- `packages/client`: Vite + vanilla TypeScript. The chat UI is at `/`, and a brush test page that works without the API is at `/test.html`.

## Setup

New to VanBot? Follow the step-by-step [setup guide](docs/SETUP.md): API key, local app, Claude app (MCP) and network access.

Requires Node 20+.

```bash
npm install
cp .env.example .env      # then put your API key in .env
npm run dev               # server on :8787, client on http://localhost:5173
```

On Windows you can instead double-click `start.bat` in the repo root. It checks Node, runs `npm install` on the first run and after `package-lock.json` changes, creates `.env` from `.env.example` and opens it in Notepad for the key, starts `npm run dev` and opens http://localhost:5173 in the browser. `start.bat test` opens the brush test page (`/test.html`) instead, which needs no API key. `start.bat live` only opens the live view of the VanBot MCP server (see Painting from the Claude app); plain `start.bat` also opens it when that server is running. Stop it with Ctrl+C or by closing the window.

Get an API key at <https://platform.claude.com/> and set `ANTHROPIC_API_KEY` in `.env`. The key lives only in `.env`, which git ignores; never commit it.

To check the API setup with one real request (costs one small call):

```bash
npm run smoke -w @vanbot/server -- "paint a red sun over a blue sea"
```

## Scripts (repo root)

| Script | What it does |
|---|---|
| `npm run dev` | API server (`node --watch` with the tsx loader) and Vite dev server together; Vite proxies `/api` to the server. Open http://localhost:5173. |
| `npm run build` | Builds `paint`, then `shared`, then the client (to `packages/client/dist`), then the server (to `packages/server/dist`). |
| `npm start` | Production: one server on `PORT` serving both the built client and the API. Run `npm run build` first. |
| `npm test` | Unit tests (vitest) for `paint` and `shared`, including visual regression tests that compare every medium with reference PNGs in `packages/paint/src/__fixtures__/visual/`. |
| `npm run test:visual:update -w @vanbot/paint` | Rewrites those reference PNGs after an intended change to the look. Check the new images before committing them. On a mismatch the test writes the actual image and a diff to `packages/paint/visual-out/`. |
| `npm run typecheck` | Type-checks all packages. |
| `npm run smoke -w @vanbot/server` | One real paint call using the `.env` settings. |
| `npm run render -- [--style id] [--medium m] [--finish] <out> a.json [b.json ...]` | Renders stroke files headlessly in Node with the brush engine; writes `<out>.png` and `<out>-grid.png`, and with `--finish` also `<out>-finished.png` (see Finished look). Options set effect defaults like the server does (see Paint media). |
| `npm run mcp` / `npm run mcp-config` | Runs the built MCP server on stdio (normally the Claude app starts it) / prints how to add it to the Claude app (see Painting from the Claude app). |
| `npm run measure-format -- [files or dirs]` | Compares the full and compact stroke formats on stroke files (default `examples/sonnet-tests`): characters, and real token counts for `MODEL` when `ANTHROPIC_API_KEY` is set (token counting is free). |
| `npm run dump-prompts -- <dir> [maxSteps]` | Writes the full system prompt for each style to `<dir>/system-<style>.md`. |
| `npm run analyze-runs -- [dir] [--by=artist\|model\|prompt\|day] [--csv=out.csv] [--since=YYYY-MM-DD]` | Summarizes the run log (see Run log): one row per run, then totals per group. |

## Settings (`.env`)

| Setting | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | | Your Anthropic API key (server only). |
| `MODEL` | `claude-haiku-5-5` | Claude model ID. |
| `CANVAS_WIDTH`, `CANVAS_HEIGHT` | `1024` | Canvas size in px (also the coordinate system Claude paints in). |
| `BACKGROUND_COLOR` | `#ffffff` | Canvas background, and the color Claude uses to "erase". |
| `MAX_STROKES_PER_STEP` | `150` | Strokes per Claude call; extra strokes are dropped. |
| `MAX_STEPS_PER_INSTRUCTION` | `5` | Automatic continue rounds per instruction (Claude sets `done: false` to get another look). For a master: steps after its phases are optional finishing steps (a master always gets one step per phase). |
| `MIN_STEPS_PER_INSTRUCTION` | `3` | Claude's `done: true` counts only from this step on; earlier the server continues anyway, unless the step painted no strokes. Claude is told the minimum and maximum in advance. `1` = no minimum. |
| `STEP_PHASES` | `false` | Experimental: each step gets a phase (sketch, big picture, details, detail fixes); see Design notes. |
| `MAX_OUTPUT_TOKENS` | `16000` | `max_tokens` per call. |
| `GRID_OVERLAY` | `true` | Draw a faint labelled 100 px grid on the image sent to Claude (never on the visible canvas). |
| `THINKING_BUDGET` | `0` | `0` = thinking off. `> 0` turns thinking on (see Design notes). |
| `EFFORT` | *(empty)* | `low`, `medium`, `high`, `xhigh` or `max`: how much work Claude puts into each step (`output_config.effort`). Empty = the model's default (`medium` on Haiku 5.5). See Design notes. |
| `PLAN_FIELD` | `true` | Adds a `plan` field to the tool call (composition plan; in later steps the review of the canvas). It is logged on the server and streamed to the browser, which shows it under each instruction as the painter's notes and keeps it in saved stroke files. |
| `MASTER_VOICE` | `off` | Experimental, masters only: lets a master speak in its own voice (see Masters). `remark` adds a short remark for you after the strokes, which never goes back to Claude, so the painting is unaffected. `review` writes the review in the plan in the master's voice ("Now" stays plain); `full` writes the whole plan in it. `review` and `full` change the reasoning itself, and need `PLAN_FIELD`. |
| `STROKE_FORMAT` | `full` | Experimental: `compact` has Claude write strokes with short keys (`c`, `w`, `h`, ...) and the path as one point list `p`, for fewer output tokens and faster steps (see Design notes). The server expands them to the normal format, so the client, saved files and the run log are unchanged. The MCP server always uses `full`. |
| `DRAFT_STEP` | `false` | Experimental: before step 1, Claude paints a quick study on a scratch copy of the canvas, sees it, and it is thrown away (see Design notes). Shown in the painter's notes; not counted as a step. |
| `DRAFT_MAX_STROKES` | `60` | Most strokes in that study. |
| `ANIMATION_MS_PER_STROKE` | `25` | Delay between strokes at the "Fast" draw speed (the default). |
| `DEFAULT_STYLE` | `classic` | Style persona preselected in the UI (see Style personas). |
| `PAPER_TEXTURE` | | Paper for every textured stroke: `smooth`, `cold` or `rough`. Empty = per style persona (see Paint media). The Paper menu in the app overrides it. |
| `APP_PASSWORD` | | If set, every `/api` request needs it in the `x-app-password` header (the UI asks for it). |
| `PORT` | `8787` | Server port. |
| `HOST` | `127.0.0.1` | Address the server listens on. The default lets only this computer reach it. Set `0.0.0.0` (or `::`) to open it to your network, and then set `APP_PASSWORD` too, or anyone who can reach it can spend your API credit. |
| `MCP_LIVE_PORT` | `8790` | Port of the MCP server's live view (see Painting from the Claude app). `0` = no live view. |
| `MCP_OUTPUT_DIR` | `paintings` | Where the MCP tool `save_picture` writes PNG and JSON; relative to the repo root unless absolute. |
| `RUN_LOG` | `false` | Log every run for later analysis (see Run log). |
| `RUN_LOG_DIR` | `logs/runs` | Folder of the run log; relative to the repo root unless absolute. |

### Run log

With `RUN_LOG=true`, the server keeps everything needed to judge a run afterwards (the folder is git-ignored):

- `<runId>.jsonl`, one per instruction in the web app. It starts with a `run` header: the instruction, the earlier instructions, artist or master, medium, paper, model, thinking, the limits, and references to the system prompt and tool schema. Each `step` line follows with the step's own prompt text, the plan, Claude's full reply (thinking included), the sanitized strokes, dropped, truncated and warnings, stop reason, tokens (input, cache read and write, output), duration and any error. Then `event` lines: `end`, with the client's result and the finished canvas, plus `undo`, `save` and `export` when the person took the run back or kept the picture.
- `<runId>/step-<n>.png`: the canvas Claude saw at each step, grid included. `<runId>/final.png` is the result. With `DRAFT_STEP`, the draft is logged as step 0 (`draft: true`, not counted in `analyze-runs` steps and strokes) and `<runId>/draft.png` is the study it painted; `analyze-runs --by=draft` compares runs with and without it.
- `prompts/<sha>.txt`: system prompts, tool schemas and MCP guides, each stored once. A changed prompt gets a new hash, so `analyze-runs --by=prompt` compares prompt versions.
- `mcp-<stamp>.jsonl`, one per MCP server process. It has every tool call with its arguments, the text Claude got back, and the images it was shown, saved as `mcp-<stamp>/call-<n>.png`.

Undo, Save and Export are only proxies for "bad" and "good", but they come for free. The run log holds instructions and pictures, so treat it like the paintings themselves.

The client reads canvas size, background, limits and animation speed from `GET /api/config`, so `.env` is the single source of truth.

### Switching from Haiku to Sonnet

Set `MODEL=claude-sonnet-5-5` in `.env` and restart the server. Nothing else needs to change. The server adapts the request to the model (see Design notes): Sonnet 5.5 doesn't accept a forced `tool_choice` or `thinking: disabled`, so VanBot uses `tool_choice: auto` with a prompt instruction to always call `paint`, and `between_tools` thinking. Sonnet costs more per token than Haiku, so check the token counts the server logs and shows in the status line.

## Stroke format

Points are `[x, y]` pixel coordinates, origin top-left.

```ts
interface Stroke {
  shape?: "round" | "square" | "flat" | "ellipse"; // default "round"
  color?: string;          // "#rrggbb"; required unless erase is true
  opacity?: number;        // 0..1, default 1
  width: number;           // brush size in px
  widthEnd?: number;       // linear taper to this width
  aspect?: number;         // tip height/width for flat (0.25) / ellipse (0.5)
  angle?: number;          // tip rotation in degrees (clockwise), fixed to the canvas
  hardness?: number;       // 0 = very soft edge, 1 = sharp (default)
  start: [number, number];
  segments?: { c1?: [number, number]; c2?: [number, number]; end: [number, number] }[];
  // Paint effects (all optional, see "Paint media" below)
  medium?: "digital" | "oil" | "dry" | "watercolor" | "ink" | "pastel" | "charcoal" | "pencil";
  load?: number;           // 0..1 paint on the brush; low = dry-brush tail. Default per medium
  texture?: number;        // 0..1 bristle streaks / grain / ragged edges. Default per artist (own medium) or medium
  color2?: string;         // second "#rrggbb" streaked in along the bristles
  wet?: boolean;           // watercolor / ink: wet-in-wet, bleeds into watercolor painted earlier in the same step
  seed?: number;           // extra seed for the texture pattern
  erase?: boolean;         // eraser: lifts paint back to the bare canvas in the stroke's shape (opacity < 1 = partial lift)
}
```

The `paint` tool input may also carry a call-level `medium` for all its strokes.

No `segments` means a single stamp (dot, filled circle, filled square, leaf). A segment without `c1`/`c2` is a straight line. See `examples/` for stroke files; paste them into `/test.html` or load them with "Load strokes". A stroke keeps at most 64 segments and a path of at most 4 × the larger canvas side (measured along the control points); sanitizing drops the rest, so one runaway stroke cannot freeze the renderer.

## Using the app

- Type an instruction and press Enter (Shift+Enter for a new line). The status line shows progress, e.g. "Painting… step 2/3 · 47 strokes".
- **New picture, then edits.** An empty canvas is a new picture: choose the **Artist**, **Medium** and **Paper**, then press **Paint**. Once something is painted, these three are fixed for the picture and shown as one line (e.g. "Impressionist · oil · rough paper"), and the button becomes **Edit**: each instruction changes the current picture ("add a boat", "make it night"). Every request of a picture is painted with the same settings, so the prompt never has to deal with parts in another style or medium.
- **New picture** (top of the panel) clears the canvas and the instruction list and opens the settings again (the last ones stay selected). Undo brings the old picture back with its settings.
- **Repaint last** appears right after New picture: it paints the previous picture's instructions again, in order, with the settings chosen for the new one. Claude paints them anew (it costs a request per step), so the picture comes out different. This is how to change the artist, medium or paper of a picture. Loaded strokes without an instruction are left out.
- **Stop** cancels the current request and the remaining steps; strokes already painted stay (Undo removes them).
- **Undo** reverts the whole last instruction, all its steps, or the last New picture.
- **Export PNG** downloads the painting. **Save strokes** downloads the full stroke log as JSON. **Load strokes** replays such a log, or a plain array of strokes.
- **Artist** picks a style persona (artist) for a new picture (see below). The choice is remembered in the browser.
- **Draw speed** sets how strokes appear (remembered in the browser). *Instant* paints everything at once; *Fast* (default) shows strokes one by one with the `ANIMATION_MS_PER_STROKE` delay; *Normal*, *Slow* and *Very slow* draw each stroke gradually along its path, like a moving brush, and pause between strokes; *Step by step* draws one stroke each time you press **Next** (or the N key). You can change the speed while painting; it applies at once. The next Claude step starts only after the current step's strokes are drawn.
- **Replay** redraws the same strokes from the empty canvas at the chosen draw speed, to show how it was painted (no request to Claude). **Stop** ends the replay and puts the finished picture back. Loading strokes also uses the draw speed; Stop there skips the rest of the animation.
- `/test.html` is a brush test page: paste stroke JSON and press Render. It works without the API and is meant for tuning the brush engine.

## Painting from the Claude app (MCP)

VanBot also runs as an MCP server, so the Claude desktop app (or Claude Code) can paint on your Claude subscription instead of the API: you chat with Claude as usual, Claude calls VanBot's tools, and the canvas is rendered on your computer with the same brush engine. No API key is used.

Setup:

1. `npm run build` (again after every code change).
2. `npm run mcp-config` prints the entry for the Claude desktop app with this checkout's paths. In the app open **Settings → Developer → Edit Config**, add it under `mcpServers`, then quit and restart the app. The same output has the `claude mcp add` command for Claude Code. Claude Code sessions opened in this repo don't need it: [.mcp.json](.mcp.json) registers the server, and you only approve it when asked.
3. In a new chat, ask for a painting, e.g. "Use VanBot: paint a sunset over the sea in watercolor". Open http://localhost:8790 to watch it live (or run `start.bat live`, which finds the port the live view actually got).

Tools:

| Tool | What it does |
|---|---|
| `new_picture` | Clears the canvas, sets artist, medium and paper, and returns the painting guide: a short note on using the tools, then the same system prompt the API gets. When Claude passes no artist (the person named none) and the app supports MCP forms (elicitation), VanBot asks the person for artist, medium and paper in a form; otherwise it uses the defaults. |
| `begin_instruction` | Starts an instruction: returns the previous instructions, the canvas (with the grid if `GRID_OVERLAY`) and the step-1 text, like the first API message. |
| `paint` | The API's `paint` tool, same schema. Sanitizes and renders the strokes, then returns the new canvas and the next step's text, or says the instruction is finished. `MIN_STEPS_PER_INSTRUCTION` and `MAX_STEPS_PER_INSTRUCTION` apply as in the app. |
| `get_canvas` | The current canvas, with or without the grid. |
| `undo` | Removes the last `paint` call. |
| `save_picture` | Writes the PNG and the paint calls (with plans) as JSON to `MCP_OUTPUT_DIR`. |

The live view (`packages/client/live.html`, served by the MCP server on `MCP_LIVE_PORT`) animates each `paint` call at the chosen draw speed and shows the painter's notes. If that port is taken (for example by a VanBot MCP server of another Claude app, or one left over from an earlier session), the server tries the next nine ports and then any free one, reports the address in `new_picture`'s result and writes it to `.vanbot-live.json`. Each Claude chat or session that uses VanBot runs its own MCP server and live view; each server also writes `.vanbot-live/<pid>.json`. `start.bat live` (or `node tools/live-url.mjs`) opens or prints the newest live view and lists all of them when there are several; plain `start.bat` also opens it when it is running. A server whose Claude app is gone exits by itself within a few seconds, and `tools/live-url.mjs` stops any such leftover it finds, so `MCP_LIVE_PORT` comes free again. In development, `npm run dev -w @vanbot/client` also proxies it at http://localhost:5173/live.html (to the port in `.vanbot-live.json` when Vite starts).

Differences from the app: the model is whatever you pick in the Claude app, which also adds its own system prompt; the guide arrives as a tool result, not as the system prompt; the tool cannot be forced; and there is no prompt caching to tune. The picture lives in the MCP server process (one per Claude app, shared by its chats) and is lost when it stops, so save what you want to keep. `npm run mcp-smoke -w @vanbot/server` checks the built server without a Claude app.

## Artists (style personas)

An artist (style persona) is how a painter sees: composition, palette, light, level of detail, use of empty space, character of the marks, and how it draws people and animals. Pick one in the Artist menu when you start a picture; it stays for all the picture's instructions.

**Artist and medium are separate.** The artist says *what the picture looks like*; the medium says *how the marks are made* (stroke widths, opacity, layering order, fixing and erasing, its natural palette). The artist's text never names a medium. The prompt joins the two: an `# Artist` block (the artist's vision and figure approach), a `# Medium` block (the guide for the medium in use, from `packages/shared/src/media-guides.ts`) and a short rule for combining them. The artist wins on composition, palette and mood; the medium wins on technique, so a Dramatic draughtsman in watercolor paints bold chiaroscuro with glazes, and a colourful Impressionist in pencil uses coloured pencils.

The **Medium** and **Paper** menus below Artist override the artist's defaults for a new picture ("Artist (…)" = the artist's own). A chosen medium replaces the artist's medium and any call-level medium the model sets; the model may still give single strokes another medium for contrast. A chosen paper replaces `PAPER_TEXTURE` and the default paper. Both choices are remembered in the browser.

| Artist (id) | Own medium | Character |
|---|---|---|
| Classic (`classic`) | oil, texture 0.3 | No extra guidance (the base prompt only). |
| Impressionist (`impressionist`) | oil, texture 0.75 | Broken colour, short visible dabs, coloured shadows, fills the canvas. |
| Airy lyricist (`watercolor`) | watercolor | Light and fresh, soft edges, lots of untouched paper, a crisp focus. |
| Bold poster (`poster`) | digital | Flat, hard shapes in 4–6 strong colours, simple silhouettes. |
| Zen minimalist (`ink`) | ink | Few tapered calligraphic strokes in black and grey, lots of empty space. |
| Detailed realist (`realist`) | oil, texture 0.25 | Consistent light and shadow, atmospheric perspective, uses all steps to refine. |
| Dreamy pastel (`pastel`) | pastel | Very soft, light pastel colours, glows, low contrast. |
| Naive / childlike (`naive`) | dry, texture 0.45, cold paper | Bright colours, dark outlines, flat symbolic shapes. |
| Careful sketcher (`pencil`) | pencil | Construction lines, varied line weight, hatched tone, the subject on a white page. |
| Dramatic draughtsman (`charcoal`) | charcoal | Big masses of dark and light, gestural lines, strong chiaroscuro. |
| Folk painter (`folk`) | oil, texture 0.15 | Flat, bright colour, decorative patterns, no perspective, the canvas filled edge to edge. |
| Quick sketcher (`sketcher`) | ink (+ watercolor washes), cold paper | Loose fast lines and a few grey tones on the white page, like an urban sketchbook. |
| Storybook illustrator (`illustrator`) | watercolor (+ ink outlines, oil fills) | Clear outlines over soft colour, expressive characters, warm palette. |

The ids of renamed artists stay the same, so saved settings and stroke logs keep working. Texture, paper and the artist's medium-specific notes (`own` in `styles.ts`, e.g. the illustrator's ink outlines and opaque fills) apply only while the artist works in its own medium; in another medium the medium's own defaults apply. Each medium has a default paper (`MEDIUM_GUIDES`): watercolor, pastel, dry, charcoal and pencil use cold-pressed paper, the others smooth.

Most artists also pick how they draw people and animals (`figures`, guidance in `packages/shared/src/figures.ts`). It is optional: Bold poster and Zen minimalist have none, because their figures are silhouettes or a few strokes and the guidance costs several hundred tokens per request.

| Approach | Artists | Character |
|---|---|---|
| academic | Classic, Detailed realist, Careful sketcher, Dramatic draughtsman | Observed proportions (7.5 heads), the head as an egg with features placed by measure, volumes, faces modelled in planes. |
| naive | Naive / childlike, Folk painter | Big heads, figures built from a few simple shapes, dot eyes and rosy cheeks, patterned clothes, friendly animals. |
| gestural | Impressionist, Airy lyricist, Dreamy pastel, Quick sketcher | Line of action first, masses rather than outlines, features only as shadows, distant figures as dabs. |
| illustrator | Storybook illustrator | Stylised proportions (5–6 heads), expressive eyes and poses, flat fills, one shadow tone, outlines last. |

The personas are defined in `packages/shared/src/styles.ts` (id, name, one-line description, `vision`, optional figure approach, default medium, optional `own` texture / paper / notes). The prompt carries only what applies: own notes only in the artist's own medium, figure guidance only if the artist has it, and the rule for joining artist and medium only when you chose another medium. To add one, add an entry there; the UI menu and the server pick it up automatically. Keep the `vision` free of medium names and medium technique (a test checks it); technique belongs in `media-guides.ts`. Each fact lives in one place: a medium guide holds only technique (stroke values, layering, fixing; not composition or focus, which are the artist's), does not repeat the look of the medium from the base prompt's list of media, and an artist's `own.notes` hold only what its medium guide does not already say. `npm run dump-prompts -- <dir> 3 all` writes the prompt for every artist × medium pair.

## Masters

A master is a closed painting setup: you name only the **subject**, and the master decides everything else. Masters are listed under "Masters" in the Artist menu (and in the MCP `new_picture` form and `style` enum). Unlike an artist, a master:

- has **its own system prompt** instead of the general one, so no general tip pulls against its style;
- paints with a few **named brushes and tones**: a stroke is `{ brush, tone, width, widthEnd?, start, segments?, angle?, dry?, wet? }`, and the server expands brush and tone into a full stroke (tip, colour, opacity, hardness, texture, load, medium) and clamps the width to the brush's range. The model cannot pick a colour or a tip the master does not have;
- fixes **medium, paper and paper colour** (the Medium and Paper menus are hidden);
- has **its own phases** (one step each), review questions and stroke budget. If `MAX_STEPS_PER_INSTRUCTION` is larger than the number of phases, the master may take optional finishing steps after the last phase (up to that many steps in all) when the sheet still needs something; it is told to stop at the end of the last phase when it does not. With `DRAFT_STEP` it paints a study first, like an artist, and the master's own effort is `EFFORT`, as for every step;
- paints **one sheet per subject** and does not retouch it: once a sheet is painted, the button becomes **New sheet** (the same subject again on blank paper; Undo brings the old sheet back), and over MCP `begin_instruction` on a finished sheet is refused with a hint to start a new one.

| Master (id) | Medium | Character |
| --- | --- | --- |
| Bot'c (`botc`) | ink on warm paper `#f4efe2` | Classical Chinese ink painting: wolf-hair, goat-hair, side and leaf-vein brushes, the five ink tones (焦 浓 重 淡 清), cinnabar, pale indigo and ochre; a cinnabar seal with a carved glyph as the last mark. Three steps: intent and bones → leaves, washes and rhythm → accents and seal. A stroke is final: no eraser, no covering paint. |
| E.H. (`eh`) | pencil on smooth off-white paper `#f8f6f1` | Simple pencil illustration: hard (2H), HB, soft (4B) and hatching pencils plus the pencil on its side, in five graphite pressures (faint → black); clean contours, hatching on the shadow side, the white page as the light, no background. Three steps: construction and contours → shading → accents and details. |
| Gearspard (`gearspard`) | pencil on smooth drafting paper `#f4f5f1` | Technical drawing: the subject simplified to basic solids in a strict isometric (or front) view, ruled lines and true ellipses. Construction (4H), thin (2H) and outline (HB) leads in four pressures (faint → dark); thick outlines against thin dashed hidden lines, dash-dot centre lines, dimension lines with arrowheads, section hatching and patent-style line shading; a frame and an empty title block. Three steps: layout and construction → outlines → line types, shading and dimensions. |
| Zornik (`zornik`) | oil on a toned ground `#a3917a` (cold-pressed) | Alla prima oil portraits in the four-colour Zorn palette (ochre, vermilion, black, white) as ready mixtures: black, shadow, deep / mid / light flesh, highlight, cool grey, ochre, vermilion and the ground colour to cut edges back. Big flat and filbert (both turn and can go dry for scumbling) and a rigger for at most 8 lines per call. Oil covers, so a correction is a better stroke over a worse one. Three steps: block-in → planes → accents and edges. |
| Cottbot (`cottbot`) | watercolour on cold-pressed white `#fbf8f1` | English watercolour landscape: squirrel mop, round, flat and rigger; raw sienna, light red, burnt sienna, pale cobalt, ultramarine, sap green, a neutral grey and a dark. Big transparent washes light to dark, clouds dropped in `wet`, the white paper saved for the lights, three or four values. Three steps: first washes → middle values → darks and details. |
| Seurabot (`seurabot`) | charcoal on rough paper `#f2ede1` | Tone drawing with no lines, after Seurat's conté drawings: side of the stick, stick point and stump in four values (veil, half, shadow, velvet), and a kneaded eraser that lifts a paper glow (at most 2 per call). Forms are values meeting, with a halo (irradiation) where light meets dark. Three steps: masses → turning the forms → velvet and glow. |
| Gougin (`gougin`) | black ink on smooth paper `#f3eee2` | Black-and-white woodcut: the inked block (solid flat black) and standing black lines, then V-gouge, U-gouge and flat chisel cuts in the paper colour carve the drawing out of the black; greys only as the spacing of cuts; an optional red block accent. Three steps: the block → carving the forms → final cuts. |
| Mondroid (`mondroid`) | flat paint on canvas white `#f4f1e8` | Neoplastic abstraction after Mondrian and De Stijl: the subject's rhythm and weight translated into black horizontal and vertical lines and a few flat planes of red, yellow and blue, white and grey-white; asymmetric, dynamic equilibrium, most of the canvas white. Both brushes (black line, plane) are ruled (`axis`): the server straightens every segment and snaps it to horizontal or vertical. Three steps: the grid → colour planes → equilibrium (done from step 2). |

Voice (experimental, `MASTER_VOICE`): each master has a `voice`: a register, the terms it thinks in, and one example review. Bot'c talks of breath, host and guest, the void and natural rhythm; E.H. talks like a kindly storyteller about what the reader sees first; Gearspard writes terse, numbered drafting-office notes about solids, axes and views. Zornik is a brisk virtuoso on values, planes and edges; Cottbot a calm, understated English watercolourist on the light and clean washes; Seurabot a solemn theorist of value and irradiation; Gougin a blunt wood carver on the block, the cut and the black. Mondroid writes like a severe Neoplasticist manifesto on pure relationships and equilibrium, with a soft spot for jazz in its remarks. A master can have a separate register for its remarks to the person (`voice.remark`): Gearspard's remarks are an old draughtsman talking warmly to an apprentice, and Gougin's the carver talking across the bench, not a status report. The levels:
- `remark`: the `paint` tool gets a `remark` field after `strokes`: one or two sentences for the person, in the master's voice. It is streamed as a `remark` event and shown as a quote under the step's headline in the painter's notes, and kept in saved stroke files and the run log. The server strips it from the transcript before the next step (`withoutRemark` in `claude.ts`), so Claude never reads it back: the plan, the strokes and the context are unchanged, at the cost of a few output tokens per step. Over MCP the client keeps its own context, so there `remark` acts as `off`.
- `review`: from step 2 on, the plan's review is written in the master's voice; the step 1 outline and "Now:" stay plain (brushes, tones, rough coordinates). The prompt asks for the same concreteness as plain notes and caps the length: the review at most 60 words, the worst three or four flaws only (a sentence cap alone was dodged with long compound sentences).
- `full`: the whole plan in the master's voice.

`review` and `full` are an experiment: thinking in the master's own terms may sharpen its judgement, or may crowd out concrete flaws and positions. Compare runs of the same subjects in the run log (its header records `masterVoice`) before keeping either on.

Masters are defined in `packages/shared/src/masters.ts`; their prompt and tool in `packages/server/src/master-prompt.ts`. `npm run render -- --master botc <out> <strokes.json> ...` renders master strokes without the API.

## Paint media

Strokes are painted in a *medium* that makes them look like real paint instead of flat digital shapes. Presets live in `packages/paint/src/media.ts`; the model only picks `medium`, `load`, `texture`, `color2` and `wet`.

| Medium | Look |
|---|---|
| `digital` | Flat colour, smooth edges: exactly the pre-media engine (pinned by a pixel-hash test). Default when nothing is set. |
| `oil` | Bristle streaks along the path, paint blob at touch-down, slight colour variation, runs a little dry at the end. Thick paint: lit from the upper left, its ridges, lumps and edges catch the light (impasto). |
| `dry` | Dry brush / crayon: scratchy broken streaks, paper grain. |
| `watercolor` | Transparent glazes (multiply: overlaps get darker, light paint cannot cover dark; only near-white still covers a little), irregular wandering edges that dry darker, pigment granulating in the paper's valleys, uneven blotches, no bristle marks. |
| `ink` | Pressed-in start, tapering lift-off, dry-brush streaks in the tail. |
| `pastel` | Grainy paper tooth, powdery edges. |
| `charcoal` | Dry drawing medium: pigment catches on the peaks of the paper (`dryTooth`), so light marks and soft edges break into white speckles while firm marks give deep, velvety black; dusty edges, coarse tooth even on smooth paper. Wide, soft strokes read as smudged tone (less tooth). |
| `pencil` | Graphite or coloured pencil: like charcoal, but a fine tooth, thin lines that taper and lighten at the ends, faint streaks along the stroke. Low opacity counts as light pressure (grainier). Tone from hatching or soft smudges. |

Defaults are resolved on the server (`paintingMaterials` in `styles.ts`): medium = stroke field → the Medium menu → call-level `medium` → the artist's `defaultMedium`; texture = stroke field → the artist's own texture (only in its own medium) → the medium's preset. Server responses and saved logs therefore carry explicit values; old logs without `medium` render exactly as before.

**Paper.** Textured strokes carry a `paper`: `smooth` (default, fine even grain), `cold` (cold-pressed, visible tooth) or `rough`. The paper is fixed to canvas coordinates and shows only through paint: grain, dry-brush strokes skipping its valleys, and watercolor granulation; the background stays flat. The server sets it: the Paper menu, else `PAPER_TEXTURE` in `.env` for every style, else the artist's own paper (only in its own medium), else the medium's paper (watercolor, pastel, dry, pencil and charcoal: `cold`). The model does not choose it.

**Wet-in-wet.** Watercolor leaves the paper wet until the end of the step (one `paint` call). A watercolor or ink stroke with `wet: true` painted into that wet area bleeds into it with a soft, feathery front and stops where the wet area ends; on dry paper it looks as without `wet`. Paint from earlier steps has dried, so the client calls `BrushRenderer.dry()` at every step (also on replay, load, undo and clear). Saved stroke logs keep their steps, so loading a log repaints it the same way.

**Eraser.** A stroke with `erase: true` lifts paint back to the bare canvas in its shape, in any medium. The background is a flat colour, so `sanitizeStroke` turns it into flat `digital` paint in `BACKGROUND_COLOR` (colour, medium, texture, `color2`, `wet` and paper are dropped; shape, width, hardness and opacity stay, so opacity below 1 is a partial lift). The renderer needs nothing special, and saved logs carry the resolved colour. The medium guides say when to use it: it is the way to fix transparent media (watercolor, ink, pencil, charcoal), while opaque media (oil, pastel, dry, digital) fix by painting over and erase only to clear an area back to the canvas.

**Finished look.** The **Finished look** checkbox below Draw speed shows the picture as a real painting: a finishing pass (`packages/paint/src/finish.ts`) lights the whole paint surface at once and shows the ground everywhere, bare areas included. Every finished stroke adds its body to a per-canvas thickness map (`surface.ts`; oil a lot, dry brush and pastel less, watercolor and ink nothing) and covers part of the relief below it (flat paint and the eraser flatten it). The pass shades the slope of paint + ground towards one light (upper left), so stacked strokes form ridges and thick oil casts short shadows with a little sheen; oil and dry brush sit on a woven canvas that thick paint buries, the other media on the picture's paper (its tooth, or a fine tooth on smooth paper), and watercolor paper buckles a little. It is shown only while nothing is being painted, and Export PNG saves it when the box is on. It never changes the painting itself: Claude always sees the plain canvas, and undo, replay and saved logs are unaffected (undo entries keep a copy of the thickness map). A 1024² pass takes about 0.2–0.3 s. Headless: `npm run render -- --finish [--ground canvas|paper|none] [--light deg] [--strength 0..2] …`.

Tune presets on `/test.html` (Medium, Paper, Texture, Load and Color 2 controls override every stroke) or headlessly: `npm run render -- --style impressionist out ex.json`, or `--medium m` / `--force-medium m` / `--texture t` / `--load l` / `--paper p`.

## Design notes

Choices made where the spec left room, and why.

**Brush engine**
- Stamps within one stroke are combined with *max coverage*, not stacked with alpha: the tip is pre-rendered as a grey coverage mask, the stamps are drawn with the `lighten` blend onto a black layer, and the layer is then turned into the stroke color with coverage as alpha. Overlapping stamps never get darker, and soft edges stay soft (plain alpha stacking makes soft brushes almost hard after a few overlaps). The layer is composited with `globalAlpha = opacity`, as the spec asks.
- Stamp spacing is `max(1, size × 0.15)` with `size` = the tip's *smaller* dimension (`width × aspect` for flat and ellipse tips), capped at `sqrt(0.4 × size)` for large tips. Without this, thin flat tips leave a sawtooth and big round tips leave visible scallops or banding.
- Big brushes (`packages/paint/src/mask.ts`): the coverage mask of a stroke whose smaller tip dimension is ≥ 128 px is stamped at 1/2–1/4 resolution and scaled up bilinearly (every stamp of a 1000 px wash touches a million pixels); hard edges are sharpened back to ~1 px. Textured strokes draw their bristle layer at reduced resolution too, never coarser than ~2.5 px per bristle.
- Paint effects (`packages/paint/src/effects.ts`, every medium but `digital`): stamps get a pressure ramp, a touch-down blob and a slow seeded wobble of position and width, plus a *dryness* (lift-off and the paint load running out, which only sets in on strokes several brush widths long and not on very wide brushes). The ends of a stroke are ragged: each bristle row stops a seeded distance short of the tip outline (more at the lift-off, more with a dry brush), except at ends beyond the canvas edge. A second layer holds a seeded 1D bristle profile across the brush, drawn as short strips rotated to the path at every stamp and scaled to the stamp's smooth width, so bristles converge on tapers. Its channels carry paint density (gaps widen with dryness), where `color2` is loaded, and per-bristle lightness. Strips are feathered along the path and drawn in order, so dryness changes blend smoothly. Per pixel: alpha = coverage × bristle density with edge noise, paper grain and wash blotches; colour gets low-frequency and per-bristle lightness variation. All randomness is seeded: the pattern from a hash of the stroke's own data (+ `seed`), grain from noise tiles fixed to canvas coordinates. The same stroke always gives the same pixels, and a partially drawn stroke is a prefix of the full one. Effect stamps and bristle textures are cached per stroke for animation. While a stroke is drawn gradually, the finished stroke is painted once and each frame reveals it through the coverage of the stamps so far (drawn incrementally at reduced resolution, dilated by the spread / bleed), so a frame costs little more than compositing, whatever the brush size; the last frame is the finished stroke itself, identical to painting it at once. Watercolor adds: the mask is sampled through a canvas-fixed displacement field (wandering edges), soft edges are firmed up a little, and pigment density rises at the drying edge (mask − blurred mask) and in the paper valleys; density ρ acts like ρ layers of the glaze. The layer is composited with `multiply` (near-white paint partly `source-over`). Wet-in-wet: the renderer keeps a canvas-sized wetness map for the current step (finished watercolor and `wet` strokes write their coverage); where a `wet` stroke lands on wet paper its mask is mixed with a widely blurred, noise-warped copy of itself, and the dried rim is left out. Impasto (oil, a little for `dry`): a height field from coverage × bristle density plus canvas-fixed lumps shades each pixel by its slope (±2 px) towards a light in the upper left; strength grows with `texture` and `load` and fades out on very wide brushes.
- Cost: an ordinary 60 px stroke takes ~8 ms per render with effects vs ~3 ms digital (Node, @napi-rs/canvas). A 1000 px wash takes ~120 ms vs ~88 ms digital, so gradual drawing of huge washes is not smooth; the stamp pass over the large mask dominates for both and is the place to optimise (e.g. a reduced-resolution mask for huge soft strokes).
- Tip masks are cached (LRU, 64 entries) and rendered at the stroke's largest width, up to 512 px; bigger brushes scale that mask up (edges of huge hard brushes are therefore slightly blurred).
- Soft square/flat tips use a separable falloff (like a blurred rectangle, with rounded soft corners); round/ellipse tips use a radial falloff.
- `angle` is clockwise in degrees (y points down); 0 means the tip's long side is horizontal. An `aspect` above 1 is turned into `1/aspect` with the angle rotated by 90°. Aspect is clamped to 0.02–1, and is ignored for round and square tips.
- If only one of `c1`/`c2` is given, it is used for both control points.
- Points are clamped to the canvas plus a margin of 5% of the larger side, so strokes can start just off-canvas.
- During development the client and server use `@vanbot/paint`'s and `@vanbot/shared`'s TypeScript sources directly through a `source` export condition (no build step); production uses the compiled `dist`.

**Claude requests** (checked against the installed SDK types and the current Anthropic docs, December 2026)
- A single `paint` tool with input `{ plan?, medium?, strokes, done }`. The JSON schema is hand-written for readable descriptions and mirrors the zod schema. Strict tool mode is off, because the server sanitizes anyway and drops only invalid strokes.
- Current models reject the old `budget_tokens` thinking, so `THINKING_BUDGET > 0` means *adaptive thinking* on current models; the number is only used as `budget_tokens` on pre-4.6 models such as `claude-haiku-4-5`. With thinking on, `tool_choice` is `auto` and the prompt tells Claude to always call `paint`.
- With `THINKING_BUDGET=0`, thinking is turned off in the form the model accepts: `disabled` (Haiku 5.5 and most models), `between_tools` (Sonnet 5.5), or not at all (Opus 5.5 and Fable can't turn thinking off, so the request omits it). The tool is forced (`tool_choice: {type: "tool"}`) where the model allows it; Opus 5.5, Sonnet 5.5 and Fable 5.1+ reject forced tool choice, so they get `auto` + the prompt instruction. These rules live in `modelPolicy()` in `packages/server/src/claude.ts`.
- `EFFORT` sets `output_config.effort`; empty leaves the model's default (`medium` on Haiku 5.5 and Opus 5.5, `high` on most others). With thinking on, effort mostly sets how deeply Claude thinks; with thinking off, only how much it writes (strokes, plan). Haiku 5.5, Opus 5 and Sonnet 5.5 can turn thinking off only at effort `high` or below, so `xhigh`/`max` with `THINKING_BUDGET=0` is sent as `high` (the server logs a warning); Haiku 4.5 and Sonnet 4.5 take no effort, so it is left out. In simulated runs (Haiku subagents with thinking on, a fox in oil and a lighthouse in watercolor, 2 steps, one run each) effort `high` beat `low` on both: clearer forms and composition, about 1.6× the strokes and 3–4× the time. Sonnet gained less: at `low` it already beat Haiku at `high`; `high` added richness (storm, depth) at 1.6–2.5× the strokes and 2–5× the time, but tried bolder last-step fixes that sometimes left visible patches. Untested with thinking off; compare with `RUN_LOG=true` and `npm run analyze-runs -- --by=model`, which groups by model, thinking and effort.
- Steps with a rolling plan: Claude is told the step budget in advance (at least `MIN_STEPS_PER_INSTRUCTION`, at most `MAX_STEPS_PER_INSTRUCTION`). Step 1 is a first pass: it plans that step and outlines the later ones, as a draft. The second-to-last step adds no new elements, so the last step only needs small touches.
- Step phases (experimental, `STEP_PHASES=true`): each step gets a phase (`stepPhase()` in `prompt.ts`), from the big picture to the details: step 1 sketches the whole composition, the steps up to about 60% of the budget review and fix the big picture (the last of them is the last step for large changes), the rest add details, and the last step fixes them. With 5 steps: sketch, big picture, final big-picture fixes, details, detail fixes. Small changes to an existing painting skip the phases. Off by default: in simulated runs with Haiku (two pictures, one run per variant) the phases fixed uncovered canvas edges but made subjects appear late and did not beat the rolling plan alone. Every later step's text (`buildInstructionText` in `packages/server/src/prompt.ts`) asks it to review the canvas first, against the instruction and its own plan from the earlier steps: list concrete flaws worst first (missing or unclear parts, marks that don't read as intended, stiff or mirrored forms, seams and streaks, placement, light and focal point). It then rewrites the plan for the steps that are left from what worked and what did not, and paints the fixes and the next part of the work. With `PLAN_FIELD` on, `plan` holds `Review: … Plan: … Now: …`. A flaw that is still there after a review is covered with opaque paint and painted again from scratch instead of patched; seams are covered with opaque paint in the colour, medium and stroke direction of the area around them, never "blended"; the last step makes only small, safe corrections, because nothing reviews it. Before the minimum step the server turns `done: true` into `false`, unless the step painted no strokes (nothing to change, e.g. after a small edit). `MIN_STEPS_PER_INSTRUCTION=1` gives the old behaviour (Claude decides when to stop); `MAX_STEPS_PER_INSTRUCTION=1` turns review off.
- Draft step (experimental, `DRAFT_STEP=true`): from the prompt alone, Claude cannot know how its strokes will look in this engine (how wide, soft, textured or opaque they come out), and step 1's mistakes stay on the real canvas. So before step 1 the client asks for a draft (`draft: true`): Claude paints a quick study of the whole instruction (at most `DRAFT_MAX_STROKES` strokes) onto a scratch copy of the canvas, which the client renders and shows in the painter's notes. Its reply goes back as the first transcript turn (`draft: true`, `draftImage`), and the tool result shows Claude the study, says it is thrown away and asks for step 1 on the unchanged real canvas, starting the plan with what the study taught it ("Study: …"). The study is not a step: it does not count towards the step budget, `done` is ignored, and its strokes never reach the real canvas or saved files. If it fails (other than Stop), step 1 runs without it. Masters paint a study too, with their own brushes and tones on a scratch copy of the empty sheet (`buildMasterDraftText` in `master-prompt.ts`); it is the one time a master's mark does not stay. It costs about one extra step of time and tokens.
- Compact stroke format (experimental, `STROKE_FORMAT=compact`): a step's time is almost all output tokens, and in the full format much of each stroke is key names (`"segments":[{"end":...}]`, `"hardness"`, `"widthEnd"`). The compact format writes `{"c":"#e76f51","w":[12,2],"h":0.5,"p":[[100,500],[200,400,300,600,400,500],[700,500]]}`: `c` color, `c2` color2, `w` width or [width, widthEnd], `o` opacity, `h` hardness, `s` shape, `a` aspect, `r` angle, and `p` the path, whose first item is the start point and each further item a line to [x, y] or a cubic Bézier [c1x, c1y, c2x, c2y, x, y]. The rarer fields keep their names. The prompt keeps naming fields by their full names and gives the mapping once. The server expands each streamed stroke (`expandCompactStroke` in `@vanbot/paint`) before sanitizing; long keys pass through, so a stroke mixing both formats still works. On the strokes in `examples/sonnet-tests` it is 38% fewer characters (132 → 82 per stroke); tokens fall by less, since numbers take most of the tokens, so measure with `npm run measure-format` and an API key, and check the paintings, before making it the default.
- Streaming: the request is streamed (`client.messages.stream`) and the tool has `eager_input_streaming: true`; without it the API buffers the whole `strokes` parameter and nothing arrives before the last stroke. The server feeds the tool input text to an incremental scanner (`JsonObjectScanner` in `packages/shared/src/json-stream.ts`) that reports each stroke once its closing brace has arrived, sanitizes it and sends it on. Only complete strokes are ever painted, so a stroke list cut off at `max_tokens` loses only its unfinished last stroke. The call-level `medium` comes before `strokes` in the tool input (the schema lists it first and asks for that), so it is known when the strokes arrive.
- `POST /api/paint` answers with newline-delimited JSON (`PaintEvent` in `packages/shared/src/api.ts`): a `stroke` event per stroke, then one `end` event (`done`, usage, Claude's reply) or `error` event. The server waits for the first stroke before it starts the response, so errors before any stroke (bad key, rate limit, a refusal) still come back as plain HTTP errors; errors after that arrive as an `error` event and the strokes already painted stay. Stop in the browser aborts the fetch, and the server aborts the Claude request.
- A response without a `paint` call counts as zero strokes and `done: true`. A missing or invalid `done` counts as `true`. If the response hits `max_tokens`, the complete strokes are kept, `done` is forced to `false`, and the next step's text tells Claude its call was cut off. A `refusal` stop reason is reported to the client as an error. If the stream breaks for another reason after strokes arrived (a dropped connection, tool input the SDK cannot parse), the strokes are kept and the next step starts a fresh conversation.
- Conversation within an instruction: every step after the first sees its earlier steps as a real conversation, so it can review the canvas against its own plan and knows the exact coordinates it painted. The server stays stateless: each `end` event carries Claude's reply (all content blocks, unchanged), and the client sends the earlier steps back as `transcript` (canvas image sent with the step, the reply, the strokes painted). The server rebuilds them as the first user message (previous instructions, the step-1 canvas, the instruction), then for each step Claude's reply and a `tool_result` answering its `paint` call with the next canvas and the step text. Earlier turns are rebuilt byte for byte the same in every request, so the conversation only grows: the prompt cache stays valid, and so do thinking blocks on models that check them. The server accepts only `text`, `thinking`, `redacted_thinking` and one `paint` `tool_use` block per replayed reply. Every step resends the earlier canvas images; when they would pass 20 MB (`MAX_TRANSCRIPT_BYTES` in the client; the API takes requests up to 32 MB), the client starts a fresh conversation, whose first message is the current canvas with the step text (no earlier plans).
- Prompt caching: one `cache_control` breakpoint on the system prompt (tools render before it, so both are cached), one on the style block, and one on the last block of the conversation, so the next step of the same instruction reads the earlier steps from the cache.
- Across instructions Claude gets only the canvas and the earlier instructions as text; the conversation starts fresh with every instruction. Strokes loaded from a file without an instruction name are not listed as previous instructions.
- No sampling parameters (`temperature` etc.) are sent; current models reject non-default values.
- Style personas are a second system block after the base prompt, with its own `cache_control` breakpoint. The base prompt stays cached when you switch styles; each style gets its own cache entry. Every style block includes its people-and-animals guidance. The style block says the style wins over the general tips where they conflict. The client fixes the artist, medium and paper for a whole picture, so the prompt never mentions parts in another style. The style id is sent per request (`style` in `POST /api/paint`); unknown ids fall back to `DEFAULT_STYLE`.
- Reported `usage.input` includes cache reads and writes; the server log shows the breakdown.

**App**
- Gradual stroke drawing: `renderStroke(ctx, stroke, progress)` renders only the first `progress` fraction of a stroke's stamps. Each animation frame restores a copy of the canvas from before the stroke and renders the stroke again with a larger progress, because stamps within a stroke combine by max coverage and can't simply be added frame by frame. Stroke duration follows path length (clamped per speed). A stroke interrupted by Stop is removed, so the history only holds whole strokes.
- The server is stateless and checks `step` against `MAX_STEPS_PER_INSTRUCTION`. The step loop runs in the client, which also keeps the step's conversation (see Claude requests).
- Strokes are animated while Claude is still writing the next ones: the step's strokes go into a queue that the animation draws from, at the chosen draw speed. The next step starts once the response has ended and all its strokes are drawn.
- Each instruction is one undo entry (canvas snapshot + history + the picture's settings), up to 30 entries. New picture and Load are undoable the same way.
- Loading a saved log replaces the painting (background + all strokes) and takes its artist, medium and paper from its first instruction that records them; loading a plain stroke array paints on top of the current canvas.
- The app password is kept in `sessionStorage` and sent as `x-app-password`; it is compared in constant time. The `/api/config` endpoint is protected too, so the UI asks for the password on the first 401.
- The client sanitizes server strokes again before rendering; the schema is shared.
- `npm start` serves `packages/client/dist` whenever it exists, so build first.

## Later (not in v1, nothing blocks them)

Server-side rendering (the brush engine is already DOM-free), saving paintings on the server, an eraser mode, rate limiting, user painting.

## Troubleshooting

- `Error 401: Password required`: enter `APP_PASSWORD` in the password field.
- `The server's Anthropic API key is missing or invalid`: set `ANTHROPIC_API_KEY` in `.env` and restart.
- If `npm install` fails with an internal npm error (`Cannot read properties of null (reading 'edgesOut')`), run `npm install --legacy-peer-deps` once.

## License

MIT, see [LICENSE](LICENSE).
