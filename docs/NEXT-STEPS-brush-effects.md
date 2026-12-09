# Next steps: paint-like brush effects

Handoff document for a fresh session. Goal: make VanBot's strokes look like real paint (bristle texture, uneven edges, brush start/end, dry brush, watercolor) instead of clean digital shapes, configurable per stroke and per style persona.

**Starter prompt for a new session:**
> Read `docs/NEXT-STEPS-brush-effects.md` and implement Phase 1. Show me before/after renders of `examples/sonnet-tests/` when done.

---

## 1. Where we are

### Tools added for testing (no API key needed)

| Command | What it does |
|---|---|
| `npm run render -- <outPrefix> a.json [b.json ...]` | Renders stroke files with the real brush engine in Node (`@napi-rs/canvas`, `tools/render-strokes.ts`). Files are painted in order on one canvas. Writes `<outPrefix>.png` and `<outPrefix>-grid.png` (with the grid Claude sees). Accepts stroke arrays, `paint` tool inputs `{plan, strokes, done}` or saved logs `{strokes}`. Output is pixel-identical to what the client renders through the same engine. |
| `npm run dump-prompts -- <outDir> [maxSteps]` | Writes the full system prompt for each style to `<outDir>/system-<style>.md` (`tools/dump-prompts.ts`). |

### Baseline test paintings

`examples/sonnet-tests/` holds the strokes from a simulated run: a Sonnet subagent played VanBot by hand-writing `paint` tool input from the real system prompt (2 steps max, no API call). These are the **baseline for before/after comparisons**: re-render them after every brush change.

| Files | Style | Instruction | Strokes |
|---|---|---|---|
| `ex1-classic-step1/2.json` | classic | paint a sunset over the sea with a sailboat | 36 + 10 |
| `ex2-impressionist-step1/2.json` | impressionist | a field of red poppies with a small farmhouse and trees on the horizon | 140 + 135 |
| `ex3-watercolor-step1/2.json` | watercolor | a lighthouse on a rocky cliff above stormy waves | 36 + 24 |
| `ex4-ink-step1.json` | ink | a heron standing in reeds under a red moon | 18 (done after step 1) |

Render e.g.: `npm run render -- /tmp/ex2 examples/sonnet-tests/ex2-impressionist-step1.json examples/sonnet-tests/ex2-impressionist-step2.json`

### What the test renders showed

- Composition is good: placement, sky gradients, focal points, prompt tips (half-set sun, flat tapered sails) are followed.
- **Everything looks digital**: every stroke is one perfect flat colour with mathematically clean edges, uniform from start to end; layers just cover each other.
  - Watercolor reads as airbrush blur (no wet edges, granulation, glazing).
  - Impressionist dabs are flat rectangles in a regular grid → stripes, not broken colour.
- The model repeats marks at regular spacing (wave arcs, glitter bars, dab rows). A prompt line will help (see Phase 0), but texture must come from the engine.
- Step use is uneven: ink stopped after step 1 with visible flaws; impressionist used step 2 to repaint its base instead of refining.

### Library research (decided: build ourselves, borrow techniques)

| Option | Verdict |
|---|---|
| [p5.brush](https://github.com/acamposuribe/p5.brush) (MIT, ~1.6k★) | Rich (pressure curves, pencils/charcoal/marker/spray, watercolor fills with bleed, hatching, seedable), but **needs WebGL2 in a browser**: no Node rendering, no guaranteed identical pixels, own draw loop, drawing-tool oriented, watercolor is fill-based not stroke-based. Good *reference* for the pressure-curve design. |
| [watercolor-canvas](https://www.npmjs.com/package/watercolor-canvas) | Unfinished; the technique (Tyler Hobbs polygon deformation, many low-opacity layers) is ~100 lines; implement ourselves. |
| [Matt Kane's bristle tool](https://dev.to/ascorbic/a-more-realistic-html-canvas-paint-tool-313b) | Technique reference for bristles (per-bristle offsets and colour jitter). |
| [Krita bristle engine](https://docs.krita.org/reference_manual/brushes/brush_engines/bristle_engine.html) | GPL C++, reference only. |
| WebGL fluid sims, aquarelle | Overkill / wrong purpose. |

Reasons to keep our engine: deterministic identical pixels (Claude's view = canvas = replay = export), DOM-free (Node renderer), `renderStroke(ctx, stroke, progress)` for gradual drawing, and the existing stroke format.

---

## 2. Current engine (`packages/paint/src/brush.ts`)

Per stroke:
1. `computeStamps(stroke)` (sampling.ts) → stamps at even arc-length spacing, interpolated width.
2. Tip mask pre-rendered (`renderTip`, cached), each stamp drawn with `lighten` onto a black layer → **max-coverage grey mask** over the stroke's bounding box.
3. `getImageData` loop turns grey into stroke colour with coverage as alpha.
4. Layer composited with `globalAlpha = opacity`, `source-over`.

Effect hooks: stamp generation (1), per-stamp drawing (2, a stamp drawn at `globalAlpha a` contributes `a·coverage`, still max-combined), per-pixel colour/alpha (3), compositing mode (4).

Schema (`schema.ts`) already says new effect fields must be optional with defaults filled in `sanitize.ts`.

---

## 3. Design

### Principles
- **Engine does the work, persona sets the default, model may override.** Few fields for the model; presets hold the tuning.
- **Deterministic**: all randomness from a seeded PRNG/noise in `shared` (no `Math.random`), seed = hash of the stroke's own data (+ optional `seed` field). Same stroke → same pixels in browser and Node, on replay/undo/export.
- **Backwards compatible**: no `medium` → `"digital"` → exactly today's output (keep a test for this).
- DOM-free, works with `progress` (partial strokes must be prefixes of the full stroke).

### New stroke fields (all optional)

| Field | Type | Meaning |
|---|---|---|
| `medium` | `"digital" \| "oil" \| "dry" \| "watercolor" \| "ink" \| "pastel"` | Preset that sets all effect parameters. |
| `load` | 0..1 | Paint on the brush: low = runs dry early (dry-brush tail). |
| `texture` | 0..1 | Strength of bristle streaks / grain / edge roughness, scaled by the preset. |
| `color2` | `#rrggbb` | Second colour loaded on the brush, streaked in along bristles. |

`paint` tool input also gets an optional call-level `medium` default (so strokes don't repeat it). Resolution order: stroke field → call-level default → persona `defaultMedium` → `"digital"`. Do the resolution on the server before sending to the client, so saved logs contain explicit values (keeps old logs and the client simple).

### Effect parameters (internal, per preset)

Put them in one table in `shared/src/media.ts`, e.g. `{ bristles, bristleContrast, jitterPos, jitterWidth, edgeNoise, pressureIn, pressureOut, dryOut, colorVar, blend: "source-over" | "multiply", edgeDarken, granulation, spread }`, tuned visually on the test page.

### Effects to implement

| Effect | Implementation sketch |
|---|---|
| Seeded noise | `shared/src/noise.ts`: mulberry32/sfc32 PRNG + 1D/2D value or simplex noise. Unit tests for determinism. |
| Pressure ramp (start/end) | Width and stamp strength ramp up over the first ~5–10 % of path length and lift off over the last ~5–10 %; a small paint "blob" at touch-down for oil. Applied to stamps in `computeStamps` or right after. |
| Paint load / dry brush | Stamp strength decays along the path depending on `load`; bristle gaps widen toward the end. |
| Bristle streaks | Second mask: at every stamp draw a 1D stripe texture (seeded per stroke, across the brush width) rotated to the path tangent, scaled to stamp width; combine with lighten. Final alpha = coverage × bristle. Independent of tip shape. |
| Edge unevenness | Low-frequency noise on stamp position (perpendicular to path) and width; per-pixel noise on low-coverage (edge) pixels in step 3. |
| Colour variation / `color2` | In step 3: modulate lightness/hue by noise; with `color2`, mix between colours by the bristle mask value. |
| Watercolor (Phase 2) | `multiply` compositing (glazes darken where they overlap); edge darkening = mask − blurred mask (blur by downscale/upscale with drawImage); granulation = multiply by a canvas-fixed paper texture; irregular spread = warp mask by noise or Hobbs-style deformed outline layers. |
| Paper grain (Phase 2) | One seeded texture fixed to canvas coordinates; affects dry brush and granulation; global `.env` setting + per persona. |

### Persona defaults (`styles.ts`, new `defaultMedium` and maybe `defaultTexture`)

| Persona | Default medium |
|---|---|
| classic | `oil` with low texture (or `digital`; decide after renders) |
| impressionist | `oil`, high texture |
| watercolor | `watercolor` |
| poster | `digital` |
| ink | `ink` (dry-brush tails) |
| realist | `oil`, low texture |
| pastel | `pastel` |
| naive | `dry` / crayon-like, medium texture |

### Prompt changes (`packages/server/src/prompt.ts`)
- Stroke format: document `medium`, `load`, `texture`, `color2` briefly.
- New short "# Media" section: one line per preset, when to override the default (e.g. crisp ink lines on a watercolor wash), and that the call-level `medium` applies to all strokes.
- Persona guidance: mention its medium where useful.
- Update `paint-tool.ts` JSON schema and the zod schema together.

---

## 4. Phases and tasks

### Phase 0: quick prompt fix (small, independent)
- [x] Add to the base prompt tips: vary size, angle, spacing and colour of repeated marks (dabs, waves, ripples, reflections); never lay them out in regular rows or grids.
- [x] Impressionist: dabs staggered and overlapping, densest where the subject is; refine in step 2 instead of repainting the base.
- [x] Follow-up after a subagent check (4 styles × 2 steps): impressionist dab sizes fit the per-step budget and flat dabs get `aspect` 0.5–0.8; tip on keeping layer order when repainting in later steps; recipe for towers/trunks (tapered flat stroke). Engine: strokes that start or end beyond the canvas edge get no touch-down/lift-off there (pale flecks at the edges).
- [x] Ragged stroke ends: rows across the path stop at seeded, different lengths at touch-down and lift-off (`raggedStart` / `raggedEnd` per medium), instead of the tip's clean geometric outline.

### Phase 1: paint feel (main work)
- [x] `shared/src/noise.ts` (seeded PRNG + noise) + tests.
- [x] `shared/src/media.ts` presets table; schema + sanitize for `medium`, `load`, `texture`, `color2` (defaults → today's output).
- [x] Brush engine: pressure ramp, paint load/dry-out, bristle mask, position/width jitter, edge noise, colour variation and `color2`. Must still respect `progress`.
- [x] Unit tests: `digital` output unchanged (pixel-compare a few strokes against current engine), determinism (same stroke → same pixels twice), progress = prefix.
- [x] `paint` tool schema (server) + call-level `medium`; server resolves defaults (stroke → call → persona → digital) before responding.
- [x] `styles.ts` `defaultMedium` per persona; prompt sections.
- [x] `/test.html`: medium dropdown + `load`/`texture`/`color2` controls, to tune presets visually.
- [x] Re-render `examples/sonnet-tests/` with persona media (override medium in the render tool, e.g. `--medium oil`), side-by-side before/after.
- [x] Check animation performance at Slow/Normal draw speed with large strokes (target: < ~20 ms per frame for a 1000 px wash). *Done after Phase 3: big brushes are stamped at 1/2–1/4 resolution (`mask.ts`, hard edges re-sharpened; example paintings change by ≤ 6/255), and animation frames of textured strokes reveal the cached finished stroke through the prefix coverage. Per frame for a 1000 px wash: digital 112 → 18 ms, oil 167 → 7 ms, watercolor 236 → 7 ms; the first frame paints the whole stroke once (~120–220 ms for a huge wash), the last frame is identical to painting at once.*
- [x] README: stroke format, media, design notes.

### Phase 2: watercolor and paper
- [x] `blend: multiply` compositing, edge darkening, granulation, irregular spread. *Also: soft watercolor edges are firmed up (`wetEdge`) so a wash keeps a visible boundary; near-white watercolor partly covers (Chinese white); prompt: watercolor is a glaze, paint light to dark, small light accents on dark paint with `oil`/`digital`.*
- [x] Global paper texture (`PAPER_TEXTURE` env + persona `defaultPaper`: `smooth` / `cold` / `rough`), also used by dry brush. *Paper shows only through paint; background stays flat. Watercolor, pastel, naive default to `cold`.*
- [x] Subagent check (watercolor lighthouse, watercolor village at dusk, pastel garden; 2 steps each). The lighthouse worked as intended: tower reserved as paper, red bands glazed, lamp opaque on top. Follow-ups: granulation scales with how deep the colour is (pale tints stayed sandpapery); pastel bristle streaks weaker (wide strokes looked like scanlines; the paper tooth carries the texture now); prompt: watercolor darks in one or two mixed washes (stacked glazes turn muddy / near-black), no complementary glazes over each other, light accents after the washes; pastel base and subject at opacity 0.7–1 (grain lightens).
- [x] Re-render ex3 (watercolor) and compare. *Oil/ink/digital on smooth paper are pixel-identical to before. A 1000 px watercolor wash costs ~230 ms/frame vs ~180 ms for oil.*

### Phase 3: wet-in-wet and impasto
- [x] Wet-in-wet: the renderer keeps a wetness map for the current step (finished watercolor and `wet` strokes write it; `BrushRenderer.dry()` at every step, replay, load, undo, clear). A stroke with `wet: true` (watercolor / ink only) mixes its mask with a widely blurred, noise-warped copy where the paper is wet (soft, feathery bleed that stops at the edge of the wet area, no dried rim); on dry paper it is unchanged. Saved logs keep their steps on load. Prompt: lay a wash, then drop `wet` strokes into it in the same call (clouds, distant trees, reflections, glows); crisp details without `wet` or later. *A wet stroke costs ~20% more (93 vs 77 ms for a 120 px curve).*
- [x] Impasto (`impasto` per medium: oil 0.5, dry 0.2): height = coverage × bristle density + lumps, shaded by its slope towards an upper-left light; scales with `texture` and `load`, fades on brushes wider than ~200 px. *Oil ~15% slower.* Watercolor, ink and digital without `wet` are pixel-identical to before.
- [ ] Subagent check: does the model use `wet` sensibly (watercolor sky / reflections)? Also check the Medium menu: a style painted in a chosen medium (e.g. impressionist in watercolor) should still read well.

### Dry drawing media
- [x] `charcoal` and `pencil` media with a `dryTooth` effect (pigment only on the paper's peaks; light pressure, i.e. low coverage or opacity, leaves the valleys white; soft wide strokes are smudges with less tooth). Charcoal uses a coarse tooth on smooth paper, pencil a fine one. "Pencil sketch" and "Charcoal drawing" personas (cold paper); prompt line on hatching and smudging.
- [x] Haiku subagent check (pencil: oak by a path, cat on a windowsill; charcoal: stormy lighthouse, pears and jug; 2 steps each). Pencil lines and hatching read well. Fixes: soft, wide strokes are smudges (little tooth, opacity = tone) and only hard or thin marks treat opacity as pressure (low-opacity smudges had turned into static); firm charcoal fills more of the tooth (darks looked like static, not velvety). Prompt: how firm a dry mark is, minimum width/opacity for fine lines, hatching vs "no regular rows", erasing with soft background-colour strokes instead of hard rectangles. Remaining weaknesses were Haiku's drawing (round "balloon" tree crowns, column-shaped pears).

### Finishing pass
- [x] Paint surface: a per-canvas thickness map built from finished strokes (`surface.ts`), kept with undo entries; animation frames do not add to it.
- [x] `finishPainting` (`finish.ts`): one light over paint + ground relief, cast shadows and sheen for oil, woven canvas for oil / dry brush, paper tooth for the rest, buckled watercolor paper. App: "Finished look" checkbox (overlay while idle, used by Export); `npm run render -- --finish`.
- [ ] Ideas from the same review: colour pickup (wet oil drags the colour below into the stroke), colour grading per medium, deckled paper edges, a "photographed painting" option (vignette, uneven light). Light direction per painting would now only need `lightAngle` from the instruction or a menu.

### Phase 4: ideas (not started)

| Idea | What it looks like | Implementation sketch | Open points |
|---|---|---|---|
| Blooms / backruns | Cauliflower-shaped pale patches with a dark, frilly rim where wetter paint runs into a wash that is already drying (classic watercolor "accident"). | Needs a drying time: store per pixel in the wetness map when it was wetted (stroke index in the step) and treat paint older than ~N strokes as damp, not wet. A `wet` stroke on damp paper: push pigment outward from its mask (density lower inside, a dark rim at a noise-warped, fractal front: threshold a blurred mask with mid- and fine-scale noise), instead of the soft bleed. | Strokes are a proxy for time, so it depends on how many strokes the model paints in a call. Opt-in (`bloom: true`)? Or automatic with a low probability (seeded)? |
| Impasto cast shadows | Thick oil strokes throw a thin shadow onto the paint beside them (lower right), so they stand off the canvas instead of only being shaded on top. | When compositing an oil stroke, first draw a darkened, slightly blurred copy of its height field offset towards the shadow side (multiply, low alpha, a few px scaled by `impasto × texture × load`), then the stroke. Grow the layer's bbox by the offset. | Has to stay subtle on a busy impressionist canvas (thousands of dabs). Skip on very wide brushes as for impasto. |
| Light direction per painting | Highlights and shadows of impasto (and cast shadows) match the painting's light (sun to the right, low evening light), not always the upper left. | A light angle per painting: from the model (call-level `light` in degrees or a word like `"left"`, `"top-right"`) or derived from the instruction, stored on each stroke at sanitize like `paper` (so replays match). The shading uses its direction instead of the fixed (−0.6, −0.8). | Who decides: the model per instruction, the person (menu), or a server setting? A per-stroke field would let one stroke differ from its neighbours, which looks wrong; prefer a per-call value resolved onto strokes. |
| Smaller follow-ups | — | Digital animation frames could use the same reveal cache as textured strokes (18 ms now for a 1000 px wash); the first frame of a huge textured stroke still paints the whole stroke (~120–220 ms), which could move into idle time while the previous stroke animates. | Only worth it if the first-frame hitch is noticeable in the app. |

---

## 5. How to verify

1. `npm test`, `npm run typecheck`, `npm run build`.
2. Before/after renders of all `examples/sonnet-tests/` (render tool, add a `--medium` override option). Look at them (Read the PNGs) and send them to the user.
3. Optional fresh model check without API key: `npm run dump-prompts -- /tmp/prompts 2`, then run Sonnet subagents in parallel that play VanBot: read `system-<style>.md`, hand-write `{plan, strokes, done}` JSON (no code-generated strokes), render with `npm run render`, view the `-grid.png`, do step 2, report. This checks whether the model uses the new fields sensibly.
4. With an API key: `npm run smoke -w @vanbot/server -- "..."` and the real app at `npm run dev`.

## 6. Open questions for the user
- Classic persona: `digital` (today) or light `oil`? *Decided: oil, texture 0.3 (as implemented since Phase 1).*
- Should the user be able to override medium in the UI (a "Medium" menu next to Style), or only via personas and the model? *Done: Medium and Paper menus below Style; a chosen medium replaces the style's and the model's call-level medium (single strokes may still differ), a chosen paper replaces `PAPER_TEXTURE` and the style's.*
- Paper texture on by default? *Decided for now: on (cold) for watercolor, pastel and naive; off (smooth) elsewhere; `PAPER_TEXTURE` overrides.*
