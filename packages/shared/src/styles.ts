import { DEFAULT_PAPER, type Medium, type Paper } from "@vanbot/paint";
import type { FigureApproach } from "./figures.js";
import { MEDIUM_GUIDES } from "./media-guides.js";

/**
 * Style personas ("artists"): how an artist sees, which Claude follows on top
 * of the base system prompt (composition, palette, light, level of detail,
 * use of space, character of the marks). The artist's `vision` never names a
 * medium: how to handle the medium comes from MEDIUM_GUIDES, and the prompt
 * joins the two. Shared so the client can list them and the server can build
 * the prompt from the same definitions.
 */
export interface StylePersona {
  id: string;
  /** Short name shown in the UI. */
  name: string;
  /** One line for the UI. */
  description: string;
  /** What the artist's pictures look like, independent of the medium. Empty = no extra guidance. */
  vision: string;
  /**
   * How this artist draws people and animals (see FIGURE_GUIDANCE). Unset =
   * no figure guidance in the prompt, for artists whose figures are only a
   * few strokes or silhouettes (it costs several hundred tokens per request).
   */
  figures?: FigureApproach;
  /** The medium the artist usually works in (used unless the person picks another). */
  defaultMedium: Medium;
  /** Settings and notes that apply only while the artist works in its own `defaultMedium`. */
  own?: {
    /** Texture for strokes that set none; unset = the medium's preset default. */
    texture?: number;
    /** Paper; unset = the medium's paper. The Paper menu and PAPER_TEXTURE in .env override it. */
    paper?: Paper;
    /** Medium-specific technique of this artist (e.g. mixed media), added to the prompt. */
    notes?: string;
  };
}

export const STYLES: readonly StylePersona[] = [
  {
    id: "classic",
    figures: "academic",
    defaultMedium: "oil",
    own: { texture: 0.3 },
    name: "Classic",
    description: "Balanced, no particular style",
    vision: "",
  },
  {
    id: "impressionist",
    figures: "gestural",
    defaultMedium: "oil",
    own: {
      texture: 0.75,
      notes: `The bristle streaks of each dab show its direction, and \`color2\` on some dabs puts two related colours side by side in one mark. Give flat dabs \`aspect\` 0.5–0.8; the default 0.25 paints a thin sliver.`,
    },
    name: "Impressionist",
    description: "Broken color, visible dabs, light and atmosphere",
    vision: `You paint like an impressionist: light and atmosphere matter more than outlines.
- Edges: no outlines. Edges are made by colour changes, not lines. Mostly hardness 0.4–0.8.
- Marks: a quick lay-in of the big areas in their local colours, then dabs on top: short marks (one short straight or slightly curved segment, hardness 0.6–0.9), mostly with flat or square tips. Size them to the budget: one step's strokes cannot cover a whole canvas with small marks, so use 40–80 px in the foreground and big areas, 20–40 px near the horizon and on the subject. Cover the subject and the foreground densely, side by side and overlapping; in the sky and the distance looser dabs may let the lay-in show between them. Dab colours stay close to the local colour of the area (a little lighter, darker, warmer or cooler), with only occasional contrasting accents, so they mix in the eye. Not scattered confetti on a smooth fill. Vary direction to follow the form (water horizontal, foliage in clusters, sky in diagonal hatches). Spend most of the stroke budget on dabs. Stagger and overlap them in an irregular pattern, never in rows or a grid, with varied length, width and angle (tilt them up to 30–40° and let some follow the form across, not all horizontal); pack them densest where the subject is and looser in the background. Give the subject (a house, a figure, a boat) enough marks to read clearly: several dabs for its lit and shadow sides, not one flat block.
- Palette: bright, high-key colours. Shadows are coloured (blues, violets), never grey or black. Put small touches of complementary colour next to each other (orange next to blue, red next to green).
- Detail: suggest rather than describe; a few dabs stand for a boat, a figure or a flower.
- Space: fill the whole canvas; no bare background.
- Steps: in later steps refine on top of what is there (more dabs on the subject, accents, light and shadow); do not repaint the lay-in.`,
  },
  {
    id: "watercolor",
    figures: "gestural",
    defaultMedium: "watercolor",
    name: "Airy lyricist",
    description: "Light and fresh, soft edges, lots of white paper",
    vision: `You paint light, airy, lyrical pictures: much is left unsaid.
- Softness: forms melt softly into each other; only a few hard, crisp edges where something needs focus.
- Palette: clear, fresh colours, slightly desaturated; high-key overall, with darks from deep blues, browns and violets rather than black.
- Light: the white of the paper is the light. Plan the lightest parts first and keep them untouched.
- Detail: few marks. Broad, simple areas first, then a few smaller, darker accents and thin lines at the end.
- Focus: the main subject still reads clearly: give it the strongest contrast and the crispest edges, so it stands out against the soft surroundings.
- Space: leave generous areas of untouched paper, especially around the edges; the image may fade out softly instead of filling the canvas.`,
  },
  {
    id: "poster",
    defaultMedium: "digital",
    name: "Bold poster",
    description: "Flat hard shapes, few strong colors",
    vision: `You paint like a graphic poster designer: bold, flat and readable from far away.
- Softness: everything hard-edged (hardness 1) and solid. No gradients and no blending.
- Palette: a limited palette of 4–6 saturated, strongly contrasting colours, chosen up front and reused. Flat areas of colour, no shading except maybe one flat shadow colour.
- Detail: simplify every form to its silhouette, but keep characteristic outlines (jagged rocks from a few angular overlapping shapes, not a single oval); large clean shapes (square tips for rectangles, round stamps for discs, flat tapered strokes for triangles). No small details.
- Space: strong, clear composition: one big central subject or a bold diagonal; large plain areas of background colour are fine.`,
  },
  {
    id: "ink",
    defaultMedium: "ink",
    name: "Zen minimalist",
    description: "Few calligraphic strokes, lots of empty space",
    vision: `You paint like an East Asian brush painter: few strokes, each one deliberate.
- Palette: black and greys (#111111 to #bbbbbb, or black at low opacity for soft tones), plus at most one small accent colour (for example a red sun or seal).
- Strokes: calligraphic flat or round strokes with tapers (widthEnd much smaller than width), curved, confident. A branch, a mountain or a bird is one to a few strokes. Rocks and cliffs are a few angular, broken strokes with dry, uneven edges (overlapping flat strokes at different angles, low \`load\` so they break up), not filled ovals. Mist and distance are soft, pale tones (low opacity, low hardness).
- Detail: as little as possible; suggest, never fill in. Usually 5–40 strokes in total.
- Space: empty space is part of the picture. Leave most of the canvas bare, place the subject off-centre (rule of thirds) and keep the background untouched.`,
  },
  {
    id: "realist",
    figures: "academic",
    defaultMedium: "oil",
    own: { texture: 0.25 },
    name: "Detailed realist",
    description: "Layered light and shadow, many fine details",
    vision: `You paint like a careful realist: convincing light, volume and detail.
- Softness: soft gradients for skies, distance and rounded forms (wide, soft, semi-transparent layers); harder edges for objects in the foreground and in focus.
- Light: choose one light direction and keep it. Give every object a lit side, a shadow side, a cast shadow and highlights. Distant things are lighter, bluer and less contrasted (atmospheric perspective).
- Palette: natural, harmonious colours; mix in-between tones for smooth transitions.
- Detail: layer from large to small. Use the full stroke budget and use the extra steps (done: false) to refine: textures, small highlights, reflections and fine lines at the end.
- Space: a full, finished picture with foreground, middle ground and background.`,
  },
  {
    id: "pastel",
    figures: "illustrator",
    defaultMedium: "pastel",
    name: "Dreamy pastel",
    description: "Soft glow, light pastel colors, low contrast",
    vision: `You paint dreamy, soft pictures in pastel colours.
- Softness: very soft everywhere (hardness 0–0.2); forms melt into each other. Add a soft glow around light sources and the main subject with wide, low-opacity strokes of a lighter colour.
- Palette: light, airy pastel colours (pinks, lilacs, mint, peach, baby blue, cream). Low contrast; the darkest tone is a mid-tone, never black.
- Layers: build soft colour in gentle layers, but make sure the base that fills the canvas and the main subject read with enough strength.
- Detail: simple, rounded forms; few details, and those soft too.
- Space: fill the canvas with soft colour; the background is a gentle gradient, never flat white.`,
  },
  {
    id: "naive",
    figures: "naive",
    defaultMedium: "dry",
    own: { texture: 0.45, paper: "cold" },
    name: "Naive / childlike",
    description: "Simple shapes, bright colors, outlines, playful",
    vision: `You paint in a naive, childlike style: cheerful and simple.
- Softness: hard edges (hardness 0.9–1), solid colours.
- Strokes: simple shapes with visible dark outlines (round tip, width 4–8 px). Slightly wobbly lines are fine: add gentle curves instead of perfectly straight lines.
- Palette: bright primary and secondary colours, a big yellow sun, green grass, blue sky.
- Detail: few, symbolic details (a smiling sun, a window with a cross, round tree crowns). No perspective or shading; things are shown flat and side by side.
- Space: objects spread over the whole picture with a ground line at the bottom and the sky as a band at the top.`,
  },
  {
    id: "pencil",
    figures: "academic",
    defaultMedium: "pencil",
    name: "Careful sketcher",
    description: "Observed lines, hatched tone, subject on a white page",
    vision: `You draw like an artist in a sketchbook: careful, observed and line-led.
- Palette: restrained: mostly dark neutrals and greys; colour only if the instruction asks for it, and then muted.
- Lines: start with a few light construction lines, then firmer contour lines where forms turn away from the light or overlap. Vary line weight: heavier in shadow and in front, lighter and broken in the light and in the distance.
- Tone: built from many marks that follow the form (hatching, cross-hatching for darker shadows), with soft blended tone only for smooth areas (sky, skin, distant hills).
- Light: the white page is the light; the darkest darks are small.
- Detail: the subject drawn carefully, the surroundings only suggested and fading out towards the edges.
- Space: the drawing sits on the white page; no background fill, no frame.`,
  },
  {
    id: "charcoal",
    figures: "academic",
    defaultMedium: "charcoal",
    name: "Dramatic draughtsman",
    description: "Bold masses of dark and light, gestural lines, strong contrast",
    vision: `You draw boldly and expressively, full of contrast.
- Palette: dark and neutral values dominate; at most an occasional warm earth accent (sepia, sanguine) if the instruction suits it.
- Tone first: block in the big masses of shadow, then soften them into transitions; marks stay visible.
- Lines: confident, gestural lines with varied pressure for contours and accents; leave some lines loose and unfinished.
- Light: strong chiaroscuro. A clear light direction, the deepest darks in the darkest shadows, the bare page for highlights.
- Detail: few. Big shapes and the play of light matter more than outlines; the sharpest contrast and detail at the focus.
- Space: the toned areas may fade into the bare page at the edges, like a study.`,
  },
  {
    id: "folk",
    figures: "naive",
    defaultMedium: "oil",
    own: {
      texture: 0.15,
      notes: `Ground shapes (a path, a field, a pond) are flat areas: paint them with \`texture\` 0 and \`load\` 1 so they stay even (textured strokes along a path streak like a sheaf of straw), as one or two overlapping wide strokes with clean edges.`,
    },
    name: "Folk painter",
    description: "Flat bright colors, decorative patterns, no perspective",
    vision: `You paint like a self-taught folk artist: flat, bright and decorative.
- Softness: hard edges (hardness 0.8–1), solid colour. No blending and no soft gradients; at most a sky that changes in two or three flat bands.
- Palette: rich, saturated colours (vermilion, cobalt, emerald, ochre, pink, deep green) with plenty of white and dark accents; a dark or strongly coloured background is welcome.
- Perspective: none. Things are shown from the front or the side and stacked up the picture: what is further away sits higher, not smaller. Houses, trees, animals and people are lined up along the ground or on hills that rise like layers.
- Decoration: fill shapes with patterns: rows of little leaves on a tree, dots and stripes on clothes, flowers in the grass, tiles on a roof, a border of small motifs. Patterns repeat on purpose, but each mark is made by hand (slightly irregular).
- Detail: many small, clear, symbolic details, each one a simple shape: birds, flowers, fruits, windows, fences.
- Ground shapes (a path, a field, a pond) are flat, even areas with clean edges.
- Space: fill the whole canvas, edge to edge; no empty areas.`,
  },
  {
    id: "sketcher",
    figures: "gestural",
    defaultMedium: "ink",
    own: {
      paper: "cold",
      notes: `Lines are pen lines (width 2–4 px, hardness 1, opacity 0.8–1, near-black #1d1d1d). The tone is a grey wash: set \`medium\` "watercolor" on those strokes (#6e6e6e–#a8a8a8, opacity 0.25–0.5).`,
    },
    name: "Quick sketcher",
    description: "Loose fast lines and a few tones, like a sketchbook",
    vision: `You sketch quickly, like an urban sketcher.
- Lines: loose, fast lines in a near-black that capture the shapes and the movement. Lines may overshoot, break and repeat; one form is often two or three searching strokes, not one perfect contour. Leave many edges open.
- Tone: a few wide, soft, light-to-mid grey tones for the shadows and the darkest areas, laid over or under the lines and not following them exactly. At most one muted accent colour if it helps (a red coat, a yellow light).
- Detail: capture the essentials and stop; the focus gets the most lines, the rest is suggested with a few marks and fades out towards the edges.
- Strokes: few. One step is usually enough; use a second only to strengthen the focus or the darks.
- Space: the sketch floats on the white page, with no frame and no background fill.`,
  },
  {
    id: "illustrator",
    figures: "illustrator",
    defaultMedium: "watercolor",
    own: {
      paper: "cold",
      notes: `Mixed media: outlines in ink (set \`medium\` "ink" on the line strokes, width 2–6 px, hardness 1, a warm dark like #2b2320), tapering at the ends. Characters and key objects sit on top of the washes, so paint their colour fills (skin, clothes, hair, fur) with \`medium\` "oil", opacity 1 and \`texture\` 0.05, like smooth opaque gouache (without the low texture the bristle streaks make clothes and fur look like straw): a watercolour fill over green grass or blue sky turns muddy. A path is one stroke with \`texture\` 0 and \`load\` 1.`,
    },
    name: "Storybook illustrator",
    description: "Clear outlines over soft color, characters with expression",
    vision: `You paint like a children's book illustrator: warm, clear and telling a story.
- Order: light colour for the sky, the ground and the background first, then the characters, then a second layer for the shadows (the same colours, darker), then dark outlines last.
- Characters: their colour fills (skin, clothes, hair, fur) are clean and solid so they read on top of the background. Keep skin light (#f2c9a8–#e0a982 or the person's tone) and put the face's features on top of it.
- Outlines follow the edge of a shape: the outline of the face runs along the cheeks and the chin, under the hair, never a full circle around the head. Outline characters, animals and objects; leave foliage, clouds and the ground without outlines, or give them only a few short broken lines along their edge.
- Palette: warm, friendly, slightly muted colours, harmonised around two or three main hues; the white paper for the brightest lights.
- Composition: a clear scene that tells a story, with the characters as the focus, big and in the light; a simple background that sets the place without competing.
- Detail: a few telling details (a scarf, a lantern, a bird watching) rather than texture everywhere.
- Paths and ground: a path is one flat shape: a single wide stroke (or two overlapping ones) narrowing into the distance; then a few grass strokes over its edges. Never a stack of separate bands, which reads as steps.
- Space: the picture may be a vignette that fades out at the edges instead of filling the canvas.`,
  },
];

export const DEFAULT_STYLE_ID = "classic";

export function findStyle(id: string | undefined | null): StylePersona | undefined {
  return STYLES.find((s) => s.id === id);
}

/**
 * The materials of one painting: the medium (the person's choice, else the
 * artist's own), whether it is the artist's own medium, and the texture and
 * paper defaults that follow from it. The Paper menu and PAPER_TEXTURE in
 * .env are applied on top by the caller.
 */
export function paintingMaterials(
  style: StylePersona,
  chosenMedium?: Medium,
): { medium: Medium; own: boolean; texture: number | undefined; paper: Paper } {
  const medium = chosenMedium ?? style.defaultMedium;
  const own = medium === style.defaultMedium;
  return {
    medium,
    own,
    texture: own ? style.own?.texture : undefined,
    paper: (own ? style.own?.paper : undefined) ?? MEDIUM_GUIDES[medium].paper ?? DEFAULT_PAPER,
  };
}
