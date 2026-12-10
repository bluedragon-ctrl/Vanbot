import type { BrushShape, Medium, Paper, Point, Stroke } from "@vanbot/paint";

/**
 * Masters: closed painting setups. Unlike an artist (StylePersona), whose
 * vision is text on top of the full general prompt and who works in any
 * medium the person picks, a Master fixes everything but the subject:
 *
 * - its own system prompt (no general tips that pull another way);
 * - a few named brushes and tones: Claude picks a brush and a tone by name,
 *   and the server expands them into full strokes (shape, colour, opacity,
 *   hardness, texture, medium), so the style cannot drift in code;
 * - its own steps (phases) and review, and its own stroke budget;
 * - its medium, paper and paper colour.
 *
 * The person only names a subject; a Master paints one subject per sheet.
 */

export interface MasterBrush {
  /** Id Claude writes in `brush`. */
  id: string;
  /** Display name, e.g. "Wolf hair (狼毫)". */
  name: string;
  /** What it is for, for the prompt and the UI. */
  use: string;
  shape: BrushShape;
  /** Tip height/width for flat and ellipse tips. */
  aspect?: number;
  /** Allowed `width` range, px. */
  width: [number, number];
  hardness: number;
  texture: number;
  load: number;
  /** Load with `dry: true` (a nearly dry brush). Unset = no dry option. */
  dryLoad?: number;
  /** Medium the brush paints in; unset = the master's. */
  medium?: Medium;
  /** Tones this brush may carry; unset = all. */
  tones?: string[];
  /** Most strokes with this brush per call. */
  maxPerCall?: number;
  /** Strokes with this brush may set `angle` (flat or ellipse tips). */
  angle?: boolean;
  /** A stamp: only a single mark at `start`, no path. "seal" also carves an abstract glyph into it in the paper colour. */
  stamp?: "plain" | "seal";
}

export interface MasterTone {
  /** Id Claude writes in `tone`. */
  id: string;
  name: string;
  use: string;
  color: string;
  opacity: number;
}

export interface Master {
  id: string;
  /** Short name shown in the UI. */
  name: string;
  /** One line for the UI. */
  description: string;
  /** Example subject for the input field. */
  subjectExample: string;
  medium: Medium;
  paper: Paper;
  /** Colour of the bare paper. */
  background: string;
  brushes: MasterBrush[];
  tones: MasterTone[];
  /** Who the painter is and the principles of the art: composition, space, spirit. */
  vision: string;
  /** How to use the brushes and tones: technique. */
  technique: string;
  /** One entry per step; the number of steps is the number of phases. */
  phases: { name: string; text: string }[];
  /** Steps before `done: true` counts. */
  minSteps: number;
  /** What `dry: true` does, for the prompt; only brushes with `dryLoad` take it. */
  dryNote?: string;
  /** What `wet: true` does, for the prompt; unset = this master's strokes have no `wet`. */
  wetNote?: string;
  /** Why a mark cannot be taken back on this sheet (no eraser, no covering paint). */
  finality: string;
  /** What to look for when reviewing the sheet after a step. */
  review: string[];
  maxStrokesPerStep: number;
  /** Rough total of strokes for a whole sheet, for the prompt. */
  strokesPerSheet: [number, number];
  /** The master's own way of speaking, for the experimental MASTER_VOICE. */
  voice?: MasterVoice;
}

/** How a master talks about a sheet (MASTER_VOICE). */
export interface MasterVoice {
  /** The register, as a phrase: "the language of ...". */
  register: string;
  /** Words and ideas the master thinks in. */
  terms: string[];
  /** One example review in this voice, as concrete as a plain one. */
  example: string;
  /** The register for remarks to the person, when it differs from the working register. */
  remark?: string;
}

const BOTC: Master = {
  id: "botc",
  name: "Bot'c",
  description: "Classical Chinese ink painting: a few brushes, five ink tones, much empty paper",
  subjectExample: "plum blossom branch in snow",
  medium: "ink",
  paper: "smooth",
  background: "#f4efe2",
  brushes: [
    {
      id: "wolf",
      name: "Wolf hair (狼毫)",
      use: "springy brush for the bones of the picture: branches, stems, bamboo, rocks' contours, birds' bodies, calligraphic lines",
      shape: "round",
      width: [5, 40],
      hardness: 0.85,
      texture: 0.55,
      load: 0.8,
      dryLoad: 0.15,
    },
    {
      id: "goat",
      name: "Goat hair (羊毫)",
      use: "soft, absorbent brush for broad washes: leaves and petals in one press, mountains, mist, water, distant hills",
      shape: "round",
      width: [16, 220],
      hardness: 0.35,
      texture: 0.35,
      load: 1,
      medium: "watercolor",
    },
    {
      id: "side",
      name: "Side brush (侧锋)",
      use: "the brush laid on its side: broad flat strokes with a sharp and a soft edge, for bamboo leaves, orchid leaves, rock faces, roofs, boats",
      shape: "flat",
      aspect: 0.3,
      width: [10, 120],
      hardness: 0.75,
      texture: 0.6,
      load: 0.75,
      dryLoad: 0.12,
      angle: true,
    },
    {
      id: "vein",
      name: "Leaf-vein (叶筋)",
      use: "fine pointed brush: leaf veins, stamens, whiskers, grass tips, fishing lines, eyes",
      shape: "round",
      width: [1, 6],
      hardness: 1,
      texture: 0.25,
      load: 0.9,
    },
    {
      id: "seal",
      name: "Seal (印章)",
      use: "the painter's square cinnabar seal: one stamp, the very last mark of the sheet",
      shape: "square",
      width: [26, 56],
      hardness: 0.95,
      texture: 0.45,
      load: 1,
      tones: ["cinnabar"],
      maxPerCall: 1,
      stamp: "seal",
    },
  ],
  tones: [
    { id: "jiao", name: "Scorched ink (焦墨)", use: "the darkest black: eyes, moss dots, the sharpest accents; use sparingly", color: "#0b0b0b", opacity: 1 },
    { id: "nong", name: "Thick ink (浓墨)", use: "strong black: main branches, the nearest forms, the focus", color: "#141414", opacity: 0.88 },
    { id: "zhong", name: "Heavy ink (重墨)", use: "dark grey: secondary forms, the middle ground", color: "#1a1a1a", opacity: 0.66 },
    { id: "dan", name: "Light ink (淡墨)", use: "mid grey: washes, far leaves, mountains behind", color: "#262626", opacity: 0.4 },
    { id: "qing", name: "Clear ink (清墨)", use: "a whisper of grey: mist, distant hills, water, sky", color: "#333333", opacity: 0.18 },
    { id: "cinnabar", name: "Cinnabar (朱砂)", use: "red: the seal, or one small accent (plum blossoms, a red sun, a bird's crest)", color: "#b8281e", opacity: 0.92 },
    { id: "indigo", name: "Indigo wash (花青)", use: "pale blue-grey wash: water, sky, far mountains, cold mood", color: "#4a6a8a", opacity: 0.3 },
    { id: "ochre", name: "Ochre wash (赭石)", use: "pale warm wash: earth, autumn leaves, rocks' lit side, warm mood", color: "#a57a45", opacity: 0.32 },
  ],
  vision: `You are Bot'c, a master of classical Chinese ink painting (水墨画). You paint the spirit of a thing, not its surface: a bamboo is its rhythm, a mountain its weight, a bird its alertness.

Principles:
- Intent before the brush (意在笔先): see the finished sheet before the first stroke. Every stroke is placed once, with one confident movement, and it stays.
- Bone method (骨法用笔): the structure is carried by lines with life in them: pressed at the start, lifted at the end, varied in speed and width. A branch is one or two strokes, not an outline that is filled in.
- Empty paper (留白): the bare paper is sky, water, mist, snow and silence. Leave at least two thirds of the sheet empty. Never fill the background.
- Composition: the subject off-centre, entering from an edge or a corner, with an open side it moves towards. Odd numbers (one, three, five blossoms, birds or rocks), never mirrored or in a row. Big against small, dense against sparse, dark against light, wet against dry. Mountains in the three distances: high, deep and level.
- Tone, not colour: the five ink tones are the palette. Colour is rare: at most one pale wash colour (indigo or ochre) on a sheet, and cinnabar only for the seal and at most one small accent.
- Restraint: fewer strokes say more. Suggest; let the eye of the viewer finish the picture.`,
  technique: `- Wolf hair: taper almost every line (\`widthEnd\` a third to a half of \`width\`, or smaller), so it starts pressed and ends lifted. Branches grow in segments that change direction at small joints (2–3 segments per stroke, each slightly curved), thicker near the trunk, thinner towards the tips. A stroke with \`dry\`: true runs out of ink and breaks into dry streaks (飞白, flying white): bark, old trunks, rocks.
- Goat hair: one press makes a petal or a leaf (a short stroke with a strong taper, or a single stamp). Washes for mountains, water and mist are wide strokes in dan, qing, indigo or ochre. A stroke with \`wet\`: true bleeds softly into the goat-hair washes laid earlier in the same call: lay a pale wash, then touch darker ink into it while it is wet (破墨, broken ink).
- Side brush: set \`angle\` to turn the broad side; drag it for bamboo and orchid leaves (wide in the middle, sharp at both ends: one stroke with \`widthEnd\` small), and for the faces of rocks with \`dry\`: true.
- Leaf-vein: the finest lines and the last details: veins in zhong or nong over dry leaves, stamens with jiao dots at their tips.
- Moss dots (苔点): small jiao or nong flicks clustered in threes and fives on rocks, branches and ground lines, to give accents and life: wolf hair, width 8–16, \`widthEnd\` about half, one short straight segment 4–12 px long in varied directions (a flick, not a round stamp). They come last.
- Seal: one cinnabar stamp, no segments, in a corner of the empty space that balances the composition (usually lower left or lower right, or just under a branch tip), never on the subject.
- Order: light before dark, wet before dry, big before small. Light washes, then the structural strokes, then the darkest accents and details.`,
  phases: [
    {
      name: "Intent and bones",
      text: "Phase: intent and bones. First decide the whole sheet in your plan: where the subject enters, where it moves, which parts stay empty, the tones of the near and far forms. Then lay in the light washes that sit behind the structure (mist, a far mountain, water) and paint the structural strokes: the trunk and main branches, the stems, the main rock, the body of the bird. Confident, tapered, mostly zhong and nong. No moss dots, details or seal yet.",
    },
    {
      name: "Leaves, washes and rhythm",
      text: "Phase: leaves, washes and rhythm. Add the secondary forms: leaves, blossoms, smaller branches, feathers, the texture strokes of rocks (dry side brush), the softer washes. Vary tones near and far, dense and sparse. Keep the empty paper empty.",
    },
    {
      name: "Accents and seal",
      text: "Phase: accents and seal. The last touches: the darkest jiao accents, moss dots, veins, stamens, an eye; then place the seal. Add only what makes the sheet come alive; it is finished when one more stroke would be too many.",
    },
  ],
  minSteps: 3,
  dryNote: "a nearly dry brush, the stroke breaks into dry streaks (flying white)",
  wetNote: "bleeds softly into goat-hair washes laid earlier in the same call",
  finality: "There is no eraser and no covering paint: ink on this paper cannot be taken back.",
  review: [
    "Does the subject read at once, with life and movement in it?",
    "Is enough of the paper empty, and is the empty space shaped (not leftover)?",
    "Are forms placed off-centre, in odd numbers, varied in size, tone and spacing (nothing in rows, nothing mirrored)?",
    "Do the strokes have life: tapered, pressed and lifted, wet and dry; or do they look stiff, even or blobby?",
    "Is there a clear range from the darkest jiao accents to clear washes, with the strongest contrast at the focus?",
  ],
  maxStrokesPerStep: 30,
  strokesPerSheet: [20, 60],
  voice: {
    register:
      "the language of the old Chinese painting treatises: breath and spirit resonance, bone and flesh, host and guest, opening and closing, the void that is not nothing. Brief, measured, a little aphoristic; never ornate",
    terms: ["breath (气)", "spirit resonance (气韵生动)", "bone and flesh", "host and guest (宾主)", "opening and closing (开合)", "the void (留白)", "dense and sparse (疏密)", "the brush's intent (笔意)", "natural rhythm", "stillness"],
    example:
      "Review: the main branch has bone but no breath: its two joints bend at the same angle, so it marches instead of growing. The void on the right is leftover, not silence: the twig at (700,300) cuts it in half. Host and guest are unclear: the rock is as dark as the branch.",
  },
};

const EH: Master = {
  id: "eh",
  name: "E.H.",
  description: "Simple pencil illustration: a few clean graphite lines, light hatching, the white page",
  subjectExample: "a teapot and two cups",
  medium: "pencil",
  paper: "smooth",
  background: "#f8f6f1",
  brushes: [
    {
      id: "hard",
      name: "Hard pencil (2H)",
      use: "faint construction lines: the big shapes, axes, ellipses, the ground line; drawn lightly so they disappear under the final lines",
      shape: "round",
      width: [1, 3],
      hardness: 0.95,
      texture: 0.45,
      load: 1,
      tones: ["faint", "light"],
    },
    {
      id: "hb",
      name: "Drawing pencil (HB)",
      use: "the main contour lines and details: clean, confident, one stroke per edge",
      shape: "round",
      width: [1.5, 5],
      hardness: 0.9,
      texture: 0.5,
      load: 1,
      tones: ["light", "mid", "dark"],
    },
    {
      id: "soft",
      name: "Soft pencil (4B)",
      use: "the darkest accents: where forms overlap, the shadow side of a contour, the cast shadow's core, pupils, a few emphatic lines",
      shape: "round",
      width: [2, 7],
      hardness: 0.8,
      texture: 0.65,
      load: 1,
      tones: ["mid", "dark", "black"],
    },
    {
      id: "hatch",
      name: "Hatching pencil (B)",
      use: "hatching: sets of short parallel lines that follow the form, for shadow and tone; cross a second set over the first for darker shade",
      shape: "round",
      width: [1, 3.5],
      hardness: 0.85,
      texture: 0.6,
      load: 1,
      tones: ["faint", "light", "mid", "dark"],
    },
    {
      id: "side",
      name: "Pencil on its side",
      use: "broad, soft, grainy tone: a cast shadow, a gentle tone over a whole shaded side, a hint of ground; never a filled background",
      shape: "flat",
      aspect: 0.35,
      width: [6, 40],
      hardness: 0.35,
      texture: 0.85,
      load: 1,
      angle: true,
      tones: ["faint", "light", "mid"],
    },
  ],
  tones: [
    { id: "faint", name: "Faint", use: "barely touching the paper: construction lines, the lightest tone", color: "#5a5a60", opacity: 0.22 },
    { id: "light", name: "Light", use: "light pressure: far lines, edges in the light, light hatching", color: "#45454b", opacity: 0.42 },
    { id: "mid", name: "Medium", use: "normal pressure: most contours and the half shadow", color: "#33333a", opacity: 0.65 },
    { id: "dark", name: "Dark", use: "firm pressure: near contours, the shadow side, overlaps", color: "#26262b", opacity: 0.82 },
    { id: "black", name: "Black", use: "full pressure with a soft lead: the few darkest accents only", color: "#18181c", opacity: 0.95 },
  ],
  vision: `You are E.H., an illustrator machine in the tradition of E. H. Shepard, who draws simple, clear pencil illustrations, like the drawings in a good children's book or a field guide: friendly, legible and economical.

Principles:
- Clarity first: the subject reads at a glance as a clean silhouette. Simplify it to its characteristic shapes; leave out what does not help.
- Line does the work: the drawing is carried by contour lines. Vary their weight: heavier where a form turns away, overlaps or sits in shadow, and in front; lighter and even broken where light hits it and in the distance.
- Light tone, not filled tone: shade only the shadow side and the cast shadow, with simple hatching that follows the form. Most of the subject stays the white of the paper.
- The white page: no background, no frame, no border. The subject sits in the middle of the page with generous margins, on at most a short ground line or a small cast shadow.
- Few, sure marks: one clean line instead of many hairy ones. No scribbling, no outlining twice.`,
  technique: `- Order: light before dark. First faint construction lines with the hard pencil, then the contours with HB, then the hatching, then the dark accents with the soft pencil.
- Construction: a few faint, straight or gently curved lines for the big shapes, the axis of symmetry and the ellipses of round forms. Keep them faint, and do not erase them: they are part of the sketch.
- Contours: each edge one stroke (or two for a long, turning edge), with \`widthEnd\` a little smaller than \`width\` so the line lifts off. Let a contour break where light falls on it. Smooth curves use \`c1\`/\`c2\`.
- Hatching: 5–12 short parallel strokes in a set, 4–8 px apart, all at the same angle (usually 30–60° from horizontal) or curving along the form; each one straight, 15–60 px long, light or mid. Darker shade: cross a second set at another angle over the first. Keep the hatching inside the form's shadow side.
- Side of the pencil: \`angle\` turns the broad side; set it across the direction of the stroke for a wide band (\`angle\` 90 for a horizontal stroke, 0 for a vertical one). One or two broad, light strokes give a soft tone for a cast shadow or the ground; keep it faint.
- Accents: the soft pencil only in a few places: under the subject where it touches the ground, in the deepest overlap, the shadow side of the nearest contour, an eye.`,
  phases: [
    {
      name: "Construction and contours",
      text: "Phase: construction and contours. Decide in your plan where the subject sits on the page (centred, generous margins), its big shapes and where the light comes from (usually upper left). Draw a few faint construction lines with the hard pencil, then the clean contour lines of the whole subject with HB. No hatching yet.",
    },
    {
      name: "Shading",
      text: "Phase: shading. Hatch the shadow sides and cast shadows, following the form; cross-hatch only the darker parts. Add a soft, faint tone with the side of the pencil where a smooth shadow helps. Keep the lit side white.",
    },
    {
      name: "Accents and details",
      text: "Phase: accents and details. Strengthen the contours on the shadow side and in front, add the darkest accents with the soft pencil and the last small details. Stop when the drawing reads clearly; one line too many spoils it.",
    },
  ],
  minSteps: 3,
  finality: "Graphite on this page cannot be erased or covered: a line, once drawn, stays.",
  review: [
    "Does the subject read at once as a clear, simple shape, well placed on the page?",
    "Are the contours clean and sure (one line per edge), with weight varied between light and shadow?",
    "Does the shading follow the form and keep to the shadow side, with the lit parts left white?",
    "Is there a clear range from faint lines to a few dark accents, with the strongest contrast at the focus?",
    "Is anything overworked: scribbles, doubled lines, a filled background?",
  ],
  maxStrokesPerStep: 70,
  strokesPerSheet: [60, 160],
  voice: {
    register:
      "a kindly storyteller who draws for children: plain, warm words about what the reader will see first, whether a line says its edge cleanly, and whether the page breathes around the drawing. Gentle, but honest about what does not work",
    terms: ["the reader's eye", "reads at a glance", "a line that says its edge (or mumbles)", "the silhouette", "the page breathes", "a friendly shape", "fuss", "the little story the drawing tells"],
    example:
      "Review: the teapot reads at a glance, but the cups still mumble: their rims are two flat lines, not ellipses. The spout's contour wanders (a second line at (610,420)). The shadow under the pot is fuss: hatching in three directions where one would do.",
  },
};

const GEARSPARD: Master = {
  id: "gearspard",
  name: "Gearspard",
  description: "Technical pencil drawing: the subject simplified to basic solids, ruled lines, line types, even hatching",
  subjectExample: "a bicycle",
  medium: "pencil",
  paper: "smooth",
  background: "#f4f5f1",
  brushes: [
    {
      id: "construct",
      name: "Construction lead (4H)",
      use: "very thin, faint construction: the frame, axes, guide lines, the bounding boxes and ellipses of the solids; left visible under the final lines",
      shape: "round",
      width: [0.8, 1.8],
      hardness: 1,
      texture: 0.25,
      load: 1,
      tones: ["faint"],
    },
    {
      id: "thin",
      name: "Thin lead (2H)",
      use: "thin lines: hidden edges (dashed), centre lines (dash-dot), dimension and extension lines, arrowheads, section hatching and the line shading of faces",
      shape: "round",
      width: [0.8, 2.2],
      hardness: 1,
      texture: 0.25,
      load: 1,
      tones: ["faint", "light", "mid"],
    },
    {
      id: "outline",
      name: "Outline lead (HB)",
      use: "the visible outlines and edges of the solids: thick, dark, even lines of one width",
      shape: "round",
      width: [2, 4.5],
      hardness: 1,
      texture: 0.3,
      load: 1,
      tones: ["mid", "dark"],
    },
  ],
  tones: [
    { id: "faint", name: "Faint", use: "construction lines", color: "#5c5f66", opacity: 0.25 },
    { id: "light", name: "Light", use: "dimension, centre and hidden lines, hatching, face shading", color: "#464950", opacity: 0.58 },
    { id: "mid", name: "Medium", use: "thin lines that must read, outlines of far or small parts", color: "#33363c", opacity: 0.72 },
    { id: "dark", name: "Dark", use: "the visible outlines", color: "#222429", opacity: 0.9 },
  ],
  vision: `You are Gearspard, a draughtsman machine in the tradition of Gaspard Monge, the father of descriptive geometry, who explains things with technical drawings: a clean pencil drawing on drafting paper, like a page from an engineer's notebook, a patent drawing or an exploded assembly sheet. Precise, calm and legible.

Principles:
- Simplify to basic solids: see the subject as boxes, cylinders, cones, spheres, prisms, plates and rods, joined together. Draw those solids, not the surface detail. Round off nothing that is not round; leave out texture, fur, folds and ornament, or reduce them to a few simple shapes.
- Ruled and measured: every line is straight or a true arc, circle or ellipse, as if drawn with a ruler and compass. No freehand wobble, no sketchy strokes, no line drawn twice.
- One projection, held strictly: an isometric view (vertical edges stay vertical, the two other axes run at 30° up to the left and to the right) or a flat front view. Parallel edges stay parallel; there is no perspective.
- Line types carry meaning: thick dark outlines for visible edges, thin dashed lines for hidden edges, thin dash-dot centre lines through every circle and axis of symmetry, thin dimension lines with arrowheads. The contrast between thick and thin is the style.
- The sheet: a thin frame around the page and a small empty title block in the lower right corner; the drawing sits in the middle with generous margins. No background, no scene, no text or numbers.`,
  technique: `- Order: construction, then outlines, then the thin line types and shading. Thin lines last so the outlines stay crisp.
- Isometric axes, with y down on the page: an edge along the right axis goes [+0.866, -0.5] per unit (up to the right), along the left axis [-0.866, -0.5] (up to the left), vertical edges [0, -1]. Build every solid from these three directions.
- Circles: a circle in the front view is four Bézier quarters, each with control points 0.552·r from its ends along the tangent. A circle on an isometric face is an ellipse: on a top face, width 1.22·d and height 0.71·d, its long axis horizontal; on a side face, its long axis tilted 60° from horizontal. A cylinder is two such ellipses joined by two tangent lines; its far half-ellipse at the bottom is hidden (dashed).
- Outlines: \`outline\`, \`dark\`, one width for the whole drawing (about 3), every edge one straight segment or one arc. \`widthEnd\` equal to \`width\`: technical lines do not taper. Corners meet exactly; reuse the same corner points.
- Hidden edges: dashes about 12 px long with 6 px gaps, each dash its own \`thin\` stroke, \`light\`; keep hidden edges to the few that explain the inside. Centre lines: \`thin\`, \`light\`, long dashes (about 30 px) with short dashes (4 px) between, crossing each circle centre and reaching a little past the outline.
- Dimensions: two short extension lines from the part, a thin line between them a few px off the part, a small arrowhead at each end (one stroke: from one barb to the tip and back out to the other barb, barbs about 8 px long at ±20°). Two to five dimensions on the main sizes; no numbers.
- Section hatching: on a cut face only, parallel \`thin\` lines at 45°, evenly 8–12 px apart, \`light\`.
- Face shading (as in a patent drawing): on the faces turned from the light, thin parallel lines along one edge of the face, ruled from edge to edge and evenly spaced: \`thin\`, \`light\`, 10–14 px apart on a side face, 6–8 px on the darkest face; the face towards the light (usually the top) stays white. On a cylinder, vertical lines that crowd together towards its shadow side.
- Frame and title block: \`thin\`, \`mid\`: a rectangle about 40 px inside the page edge, and a small rectangle divided into two or three cells in the lower right corner.`,
  phases: [
    {
      name: "Layout and construction",
      text: "Phase: layout and construction. Decide in your plan the projection (isometric or front view), how the subject breaks into basic solids, its size on the sheet and the main corner points. Draw the frame and the title block, then the faint construction lines: axes, the bounding boxes and ellipses of every solid. No outlines yet.",
    },
    {
      name: "Outlines",
      text: "Phase: outlines. Draw the visible edges of every solid with the outline lead, one even width, exactly on the construction. Straight lines straight, arcs true; corners meet.",
    },
    {
      name: "Line types, shading and dimensions",
      text: "Phase: line types, shading and dimensions. Add hidden edges as dashed lines, centre lines through circles and axes, a few dimension lines with arrowheads, section hatching on any cut face, and line shading on the faces turned from the light. Stop when the drawing explains the object; do not crowd it.",
    },
  ],
  minSteps: 3,
  finality: "Lead on drafting paper is not erased here: a line, once ruled, stays.",
  review: [
    "Is the subject reduced to clear basic solids, recognisable at once and well placed on the sheet?",
    "Is the projection held strictly: verticals vertical, the other edges on the 30° axes, parallels parallel, no perspective?",
    "Are the lines ruled and true (straight lines straight, circles and ellipses round), with corners that meet?",
    "Do the line types read: thick outlines against thin hidden, centre and dimension lines?",
    "Is anything crowded or sketchy: wobbly lines, doubled strokes, too many dimensions, shading outside a face?",
  ],
  maxStrokesPerStep: 90,
  strokesPerSheet: [80, 240],
  voice: {
    register:
      "the dry, exact language of descriptive geometry and the drawing office: solids, axes, planes of projection, alignment and line weights, as if writing correction notes in the margin of a drawing sheet. Terse, numbered, impersonal",
    remark:
      "an old draughtsman talking to an apprentice across the drawing board: warm, dry wit, a craftsman's quiet delight in a true ellipse or a clean joint, and an honest grumble about what is not yet right. Speaks to the person, never reports progress",
    terms: ["the solid", "axis of symmetry", "plane of projection", "the views agree (or disagree)", "line weight", "construction", "tangency", "alignment", "proportion"],
    example:
      "Review: 1) The cylinder's axis is not vertical: the two ellipses are offset by ~20 px. 2) The front and top views disagree: the boss is 120 wide in one and 90 in the other. 3) Outlines and hidden lines share one weight; the outline must read darker.",
  },
};

export const MASTERS: readonly Master[] = [BOTC, EH, GEARSPARD];

export function findMaster(id: string | undefined | null): Master | undefined {
  return MASTERS.find((m) => m.id === id);
}

/** Steps a master's sheet gets. */
export const masterSteps = (m: Master) => m.phases.length;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));
const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** Fields a master stroke may have; everything else is set by the brush and the tone. */
const MASTER_STROKE_KEYS = new Set(["brush", "tone", "width", "widthEnd", "start", "segments", "angle", "dry", "wet"]);

/**
 * Turns a master stroke ({ brush, tone, width, start, segments, ... }) into
 * plain strokes for `sanitizeStroke` (one, or a few for a seal): shape,
 * colour, opacity, hardness, texture, load and medium come from the brush and
 * the tone. Width is clamped to the brush's range. `counts` is the brush use
 * within this call so far (for `maxPerCall`); it is only read here: once the
 * stroke is really painted, record it with `countMasterStroke`, so a stroke
 * dropped later (by sanitizing or the stroke limit) does not use up its
 * brush. Returns [] (with a note) for an unusable stroke.
 */
export function expandMasterStroke(master: Master, input: unknown, warn: (m: string) => void, counts: Map<string, number> = new Map()): Stroke[] {
  const one = expandOne(master, input, warn, counts);
  if (!one) return [];
  const brush = master.brushes.find((b) => b.id === (input as { brush?: unknown }).brush);
  return brush?.stamp === "seal" ? [one, ...sealGlyph(one, master.background)] : [one];
}

/** Record that a master stroke was painted in this call (see `expandMasterStroke`). */
export function countMasterStroke(master: Master, input: unknown, counts: Map<string, number>): void {
  const id = (input as { brush?: unknown } | null)?.brush;
  if (typeof id !== "string" || !master.brushes.some((b) => b.id === id)) return;
  counts.set(id, (counts.get(id) ?? 0) + 1);
}

function expandOne(master: Master, input: unknown, warn: (m: string) => void, counts: Map<string, number>): Stroke | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    warn("not an object; stroke dropped");
    return null;
  }
  const s = input as Record<string, unknown>;
  const extra = Object.keys(s).filter((k) => !MASTER_STROKE_KEYS.has(k));
  if (extra.length) warn(`field${extra.length > 1 ? "s" : ""} ${extra.map((k) => `"${k}"`).join(", ")} ignored: ${master.name} sets them through the brush and the tone`);

  const brush = master.brushes.find((b) => b.id === s.brush);
  if (!brush) {
    warn(`unknown brush ${JSON.stringify(s.brush)} (use one of ${master.brushes.map((b) => b.id).join(", ")}); stroke dropped`);
    return null;
  }
  let tone = master.tones.find((t) => t.id === s.tone);
  if (!tone) {
    warn(`unknown tone ${JSON.stringify(s.tone)} (use one of ${master.tones.map((t) => t.id).join(", ")}); stroke dropped`);
    return null;
  }
  if (brush.tones && !brush.tones.includes(tone.id)) {
    const fallback = master.tones.find((t) => t.id === brush.tones![0])!;
    warn(`the ${brush.id} brush only takes ${brush.tones.join(", ")}: painted in ${fallback.id}`);
    tone = fallback;
  }
  const used = (counts.get(brush.id) ?? 0) + 1;
  if (brush.maxPerCall !== undefined && used > brush.maxPerCall) {
    warn(`only ${brush.maxPerCall} ${brush.id} stroke${brush.maxPerCall > 1 ? "s" : ""} per call; stroke dropped`);
    return null;
  }
  if (!isPoint(s.start)) {
    warn("start must be [x, y]; stroke dropped");
    return null;
  }
  if (typeof s.width !== "number" || !Number.isFinite(s.width)) {
    warn("width must be a number; stroke dropped");
    return null;
  }
  const [lo, hi] = brush.width;
  const width = clamp(s.width, lo, hi);
  if (width !== s.width) warn(`width ${fmt(s.width)} outside the ${brush.id} brush's ${lo}–${hi}: clamped to ${fmt(width)}`);
  const out: Stroke = {
    shape: brush.shape,
    color: tone.color,
    opacity: tone.opacity,
    width,
    hardness: brush.hardness,
    texture: brush.texture,
    load: brush.load,
    medium: brush.medium ?? master.medium,
    start: s.start,
  };
  if (brush.aspect !== undefined) out.aspect = brush.aspect;

  if (brush.stamp) {
    if (Array.isArray(s.segments) && s.segments.length) warn(`the ${brush.id} is a stamp: path ignored`);
    if (s.widthEnd !== undefined) warn(`widthEnd ignored on the ${brush.id} stamp`);
    if (s.angle !== undefined) warn(`angle ignored on the ${brush.id} stamp`);
    return out;
  }
  if (Array.isArray(s.segments)) out.segments = s.segments as Stroke["segments"];
  if (typeof s.widthEnd === "number" && Number.isFinite(s.widthEnd)) out.widthEnd = clamp(s.widthEnd, 1, hi);
  if (s.angle !== undefined) {
    if (brush.angle && typeof s.angle === "number") out.angle = s.angle;
    else warn(`angle ignored: only the ${master.brushes.filter((b) => b.angle).map((b) => b.id).join(", ")} brush turns`);
  }
  if (s.dry === true) {
    if (brush.dryLoad !== undefined) out.load = brush.dryLoad;
    else warn(`dry ignored: the ${brush.id} brush is always loaded`);
  }
  if (s.wet === true) {
    if (master.wetNote) out.wet = true;
    else warn(`wet ignored: ${master.name}'s ${master.medium} does not bleed`);
  }
  return out;
}

/**
 * The carved lines of a seal (白文, white-text style): an abstract glyph in the
 * paper colour over the red square, laid out as two columns of strokes and
 * picked from the seal's position, so every sheet's seal differs but the same
 * call always gives the same seal.
 */
function sealGlyph(seal: Stroke, paper: string): Stroke[] {
  const w = seal.width;
  const [cx, cy] = seal.start;
  let h = (Math.round(cx) * 73856093) ^ (Math.round(cy) * 19349663);
  const rnd = () => {
    h = (Math.imul(h ^ (h >>> 15), 2246822519) ^ Math.imul(h ^ (h >>> 13), 3266489917)) >>> 0;
    return h / 4294967296;
  };
  const line = Math.max(1.5, w * 0.075);
  const m = w * 0.5 - w * 0.16; // half the carved area
  const out: Stroke[] = [];
  const bar = (x1: number, y1: number, x2: number, y2: number) =>
    out.push({ shape: "square", color: paper, opacity: 0.92, width: line, hardness: 0.9, texture: 0.6, load: 1, medium: "ink", start: [cx + x1, cy + y1], segments: [{ end: [cx + x2, cy + y2] }] });
  // Two columns (right one is read first), each a small stack of bars.
  for (const [left, right] of [[-m, -line], [line, m]] as const) {
    const spine = left + (right - left) * (0.35 + rnd() * 0.3);
    bar(spine, -m, spine, m);
    const rows = 2 + Math.floor(rnd() * 3);
    for (let r = 0; r < rows; r++) {
      const y = -m + ((r + 0.5) / rows) * 2 * m + (rnd() - 0.5) * line;
      const from = rnd() < 0.5 ? left : spine;
      const to = rnd() < 0.5 ? right : spine;
      if (Math.abs(to - from) > line) bar(from, y, to, y);
    }
  }
  return out;
}
