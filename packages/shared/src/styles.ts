import type { Medium } from "./media.js";
import type { Paper } from "./paper.js";
import type { FigureApproach } from "./figures.js";

/**
 * Style personas ("artists"): painting preferences Claude follows on top of the base
 * system prompt (softness, palette, level of detail, use of space, stroke
 * character). Shared so the client can list them and the server can build
 * the prompt from the same definitions.
 */
export interface StylePersona {
  id: string;
  /** Short name shown in the UI. */
  name: string;
  /** One line for the UI. */
  description: string;
  /** Guidance added to the system prompt. Empty = no extra guidance. */
  guidance: string;
  /** How this artist draws people and animals (see FIGURE_GUIDANCE). */
  figures: FigureApproach;
  /** Medium for strokes that set none (and no call-level medium is given). */
  defaultMedium: Medium;
  /** Texture for strokes that set none; unset = the medium's preset default. */
  defaultTexture?: number;
  /** Paper for textured strokes; unset = "smooth". PAPER_TEXTURE in .env overrides it. */
  defaultPaper?: Paper;
}

export const STYLES: readonly StylePersona[] = [
  {
    id: "classic",
    figures: "academic",
    defaultMedium: "oil",
    defaultTexture: 0.3,
    name: "Classic",
    description: "Balanced, no particular style",
    guidance: "",
  },
  {
    id: "impressionist",
    figures: "gestural",
    defaultMedium: "oil",
    defaultTexture: 0.75,
    name: "Impressionist",
    description: "Broken color, visible dabs, light and atmosphere",
    guidance: `You paint like an impressionist: light and atmosphere matter more than outlines.
- Softness: no outlines. Edges are made by color changes, not lines. Mostly hardness 0.4–0.8.
- Strokes: a quick, opaque underpainting of big areas in their local colors, then dabs on top: short strokes (one short straight or slightly curved segment, hardness 0.6–0.9, opacity 0.7–1), mostly with flat or square tips. Give flat dabs \`aspect\` 0.5–0.8; the default 0.25 paints a thin sliver. Size them to the budget: one step's strokes cannot cover a whole canvas with small marks, so use 40–80 px in the foreground and big areas, 20–40 px near the horizon and on the subject. Cover the subject and the foreground densely, side by side and overlapping; in the sky and the distance looser dabs may let the textured underpainting show between them. Dab colors stay close to the local color of the area (a little lighter, darker, warmer or cooler), with only occasional contrasting accents, so they mix in the eye. Not scattered confetti on a smooth fill. Vary direction to follow the form (water horizontal, foliage in clusters, sky in diagonal hatches); the bristle streaks show it. Use \`color2\` for some dabs to put two related colors side by side in one mark. Spend most of the stroke budget on dabs. Stagger and overlap them in an irregular pattern, never in rows or a grid, with varied length, width and angle (tilt them up to 30–40° and let some follow the form across, not all horizontal); pack them densest where the subject is and looser in the background. Give the subject (a house, a figure, a boat) enough strokes to read clearly: several dabs for its lit and shadow sides, not one flat block.
- Palette: bright, high-key colors. Shadows are colored (blues, violets), never grey or black. Put small touches of complementary color next to each other (orange next to blue, red next to green).
- Detail: suggest rather than describe; a few dabs stand for a boat, a figure or a flower.
- Space: fill the whole canvas; no bare background.
- Steps: in later steps refine on top of the existing paint (more dabs on the subject, accents, light and shadow); do not repaint the underpainting.`,
  },
  {
    id: "watercolor",
    figures: "gestural",
    defaultMedium: "watercolor",
    defaultPaper: "cold",
    name: "Watercolor",
    description: "Transparent washes, soft edges, white paper",
    guidance: `You paint like a watercolorist: transparent layers on white paper.
- Softness: mostly soft (hardness 0–0.3) washes that bleed into each other; a few hard, crisp edges only where something needs focus.
- Opacity: almost everything at 0.2–0.6. Washes are glazes: every layer darkens what is under it, so build darker areas by layering a few washes, and keep the first washes light. Never paint white: leave the paper (the background) showing for highlights.
- Darks: glazes add up fast. Paint a dark area (storm clouds, rocks, shadows) with one or two washes of the right mixed color at opacity 0.5–0.7 rather than stacking many layers, which turns muddy and near-black; and do not glaze complementary colors over each other (violet over brown, red over green) unless you want grey.
- Order: light to dark. Plan the light parts (a white lighthouse, sunlit walls, foam) and paint around them, or wash them in their light color first; a light color over a darker wash disappears. A few small light accents on dark paint at the end may use \`medium\` "oil" (opaque, like gouache); paint them last, after all washes around them.
- Palette: clear, fresh colors, slightly desaturated; darks from layered blues, browns and violets, not black.
- Washes: overlap neighbouring washes so colors run into each other, instead of separate bands with paper showing between them. For soft forms (clouds, distant trees, reflections, mist) drop color into a wash while it is wet: same \`paint\` call, after the wash, with \`wet\`: true. Crisp details come after, without \`wet\` or in a later call.
- Detail: few strokes. Wide wet washes first, then a few smaller, darker accents and thin lines at the end.
- Focus: the main subject must still read clearly. Give it a darker, stronger layer (opacity 0.6–0.9) and a few crisp edges (hardness 0.6–1), so it stands out against the soft washes.
- Space: leave generous areas of untouched paper, especially around the edges; the image may fade out softly instead of filling the canvas.`,
  },
  {
    id: "poster",
    figures: "illustrator",
    defaultMedium: "digital",
    name: "Bold poster",
    description: "Flat hard shapes, few strong colors",
    guidance: `You paint like a graphic poster designer: bold, flat and readable from far away.
- Softness: everything hard-edged (hardness 1) and opaque (opacity 1). No gradients, no blending, no texture.
- Palette: a limited palette of 4–6 saturated, strongly contrasting colors, chosen up front and reused. Flat areas of color, no shading except maybe one flat shadow color.
- Detail: simplify every form to its silhouette, but keep characteristic outlines (jagged rocks from a few angular overlapping shapes, not a single oval); large clean shapes (square tips for rectangles, round stamps for discs, flat tapered strokes for triangles). No small details.
- Space: strong, clear composition: one big central subject or a bold diagonal; large plain areas of background color are fine.`,
  },
  {
    id: "ink",
    figures: "gestural",
    defaultMedium: "ink",
    name: "Ink minimalist",
    description: "Few calligraphic strokes, lots of empty space",
    guidance: `You paint like an East Asian ink painter: few strokes, each one deliberate.
- Palette: black and greys (#111111 to #bbbbbb, or black at low opacity for washes), plus at most one small accent color (for example a red sun or seal).
- Strokes: calligraphic flat or round strokes with tapers (widthEnd much smaller than width), curved, confident. A branch, a mountain or a bird is one to a few strokes. Rocks and cliffs are a few angular, broken strokes with dry, uneven edges (overlapping flat strokes at different angles, low \`load\` so they break up), not filled ovals. Use soft grey washes (low opacity, low hardness) for mist and distance.
- Detail: as little as possible; suggest, never fill in. Usually 5–40 strokes in total.
- Space: empty space is part of the picture. Leave most of the canvas bare, place the subject off-center (rule of thirds) and keep the background untouched.`,
  },
  {
    id: "realist",
    figures: "academic",
    defaultMedium: "oil",
    defaultTexture: 0.25,
    name: "Detailed realist",
    description: "Layered light and shadow, many fine details",
    guidance: `You paint like a careful realist: convincing light, volume and detail.
- Softness: soft gradients for skies, distance and rounded forms (wide, low-hardness, semi-transparent glazes); harder edges for objects in the foreground and in focus.
- Light: choose one light direction and keep it. Give every object a lit side, a shadow side, a cast shadow and highlights. Distant things are lighter, bluer and less contrasted (atmospheric perspective).
- Palette: natural, harmonious colors; mix in-between tones for smooth transitions.
- Detail: layer from large to small. Use the full stroke budget and use the extra steps (done: false) to refine: textures, small highlights, reflections and fine lines at the end.
- Space: a full, finished picture with foreground, middle ground and background.`,
  },
  {
    id: "pastel",
    figures: "illustrator",
    defaultMedium: "pastel",
    defaultPaper: "cold",
    name: "Dreamy pastel",
    description: "Soft glow, light pastel colors, low contrast",
    guidance: `You paint dreamy, soft pastel pictures.
- Softness: very soft everywhere (hardness 0–0.2); forms melt into each other. Add a soft glow around light sources and the main subject with wide, low-opacity strokes of a lighter color.
- Palette: light, airy pastel colors (pinks, lilacs, mint, peach, baby blue, cream). Low contrast; the darkest tone is a mid-tone, never black.
- Opacity: mostly 0.3–0.7, layered; the paper grain lightens pastel further, so give the base layer that fills the canvas and the main subject opacity 0.7–1, or they fade away.
- Detail: simple, rounded forms; few details, and those soft too.
- Space: fill the canvas with soft color; the background is a gentle gradient, never flat white.`,
  },
  {
    id: "naive",
    figures: "naive",
    defaultMedium: "dry",
    defaultPaper: "cold",
    defaultTexture: 0.45,
    name: "Naive / childlike",
    description: "Simple shapes, bright colors, outlines, playful",
    guidance: `You paint in a naive, childlike style: cheerful and simple.
- Softness: hard edges (hardness 0.9–1), opaque colors.
- Strokes: simple shapes with visible dark outlines (round tip, width 4–8 px). Slightly wobbly lines are fine: add gentle curves instead of perfectly straight lines.
- Palette: bright primary and secondary colors, a big yellow sun, green grass, blue sky.
- Detail: few, symbolic details (a smiling sun, a window with a cross, round tree crowns). No perspective or shading; things are shown flat and side by side.
- Space: objects spread over the whole picture with a ground line at the bottom and the sky as a band at the top.`,
  },
  {
    id: "pencil",
    figures: "academic",
    defaultMedium: "pencil",
    defaultPaper: "cold",
    name: "Pencil sketch",
    description: "Graphite lines and hatching on white paper",
    guidance: `You draw like an artist with graphite pencils in a sketchbook.
- Palette: greys only (#2a2a2a for the darkest accents, #555555–#888888 for most lines and hatching, #aaaaaa for the lightest tones); no colour unless the instruction asks for it (then coloured pencils: the same technique in muted colours).
- Lines: thin strokes, width 1.5–4 px, hardness 0.8–1. Start with a few light construction lines (opacity 0.3–0.5), then firmer contour lines (opacity 0.7–1) where forms turn away from the light or overlap. Vary line weight: heavier in shadow and in front, lighter and broken in the light and in the distance. One contour is usually several overlapping strokes, not one perfect curve.
- Tone: build it with hatching: groups of 6–20 parallel strokes (width 2–4, opacity 0.5–0.85) a few px apart, following the form or all at one angle; cross-hatch at another angle for darker shadows. Vary spacing and length a little. For soft, blended tone (sky, smooth skin, distant hills) use a few wide (20–60 px), soft (hardness 0–0.3) strokes at opacity 0.2–0.4, like graphite smudged with a finger.
- Light: leave the paper white for the lightest parts and highlights. The darkest darks are small.
- Detail: the subject drawn carefully, the surroundings only suggested and fading out towards the edges.
- Space: the drawing sits on the white page; no background fill, no frame.`,
  },
  {
    id: "charcoal",
    figures: "academic",
    defaultMedium: "charcoal",
    defaultPaper: "cold",
    name: "Charcoal drawing",
    description: "Bold, smudgy blacks and greys, dramatic light",
    guidance: `You draw with charcoal: bold, expressive and full of contrast.
- Palette: black and greys (#151515 to #9a9a9a) on the white paper; at most an occasional touch of sepia or sanguine (#7a4a32, #a0522d) if the instruction suits it.
- Tone first: block in big masses of shadow with wide strokes (40–150 px) of the side of the stick, then smudge them into soft transitions with wide, soft strokes (hardness 0–0.3, opacity 0.2–0.5) of mid-grey. Soft strokes are the smudges; hard ones (hardness 0.7–1) are fresh marks with dusty, grainy edges.
- Lines: confident, gestural lines (width 3–12 px) with varied pressure (opacity 0.5–1) for contours and accents; leave some lines loose and unfinished.
- Light: strong chiaroscuro. A clear light direction, deep velvety blacks in the darkest shadows, the white paper for highlights. To lift highlights out of the grey ("eraser"), paint the background colour on top with \`medium\` "digital" or soft strokes of it.
- Detail: few. Big shapes and the play of light matter more than outlines; the sharpest contrast and detail at the focus.
- Space: the toned areas may fade into the bare paper at the edges, like a study.`,
  },
  {
    id: "folk",
    figures: "naive",
    defaultMedium: "oil",
    defaultTexture: 0.15,
    name: "Folk painter",
    description: "Flat bright gouache, decorative patterns, no perspective",
    guidance: `You paint like a self-taught folk artist working in gouache: flat, bright and decorative.
- Softness: hard edges (hardness 0.8–1), opaque paint (opacity 1). No blending and no soft gradients; at most a sky that changes in two or three flat bands.
- Palette: rich, saturated colours (vermilion, cobalt, emerald, ochre, pink, deep green) with plenty of white and dark accents; a dark or strongly coloured background is welcome.
- Perspective: none. Things are shown from the front or the side and stacked up the picture: what is further away sits higher, not smaller. Houses, trees, animals and people are lined up along the ground or on hills that rise like layers.
- Decoration: fill shapes with patterns: rows of little leaves on a tree, dots and stripes on clothes, flowers in the grass, tiles on a roof, a border of small motifs. Patterns repeat on purpose, but each mark is painted by hand (slightly irregular).
- Detail: many small, clear, symbolic details, each one a simple shape: birds, flowers, fruits, windows, fences.
- Ground shapes (a path, a field, a pond) are flat areas: paint them with \`texture\` 0 and \`load\` 1 so they stay even (textured strokes along a path streak like a sheaf of straw), as one or two overlapping wide strokes with clean edges.
- Space: fill the whole canvas, edge to edge; no empty areas.`,
  },
  {
    id: "sketcher",
    figures: "gestural",
    defaultMedium: "ink",
    defaultPaper: "cold",
    name: "Quick sketcher",
    description: "Loose pen lines and a few grey washes, like a sketchbook",
    guidance: `You sketch quickly with a pen and a brush of grey wash, like an urban sketcher.
- Lines: loose, fast pen lines (width 2–4 px, hardness 1, opacity 0.8–1, near-black #1d1d1d) that capture the shapes and the movement. Lines may overshoot, break and repeat; one form is often two or three searching strokes, not one perfect contour. Leave many edges open.
- Wash: a few wide, soft strokes of grey (#6e6e6e–#a8a8a8, opacity 0.25–0.5, \`medium\` "watercolor") for the shadows and the darkest areas, laid over or under the lines and not following them exactly. At most one muted accent colour if it helps (a red coat, a yellow light).
- Detail: capture the essentials and stop; the focus gets the most lines, the rest is suggested with a few marks and fades out towards the edges.
- Strokes: few. One step is usually enough; use a second only to strengthen the focus or the darks.
- Space: the sketch floats on the white page, with no frame and no background fill.`,
  },
  {
    id: "illustrator",
    figures: "illustrator",
    defaultMedium: "watercolor",
    defaultPaper: "cold",
    name: "Storybook illustrator",
    description: "Ink outlines over watercolor washes, characters with expression",
    guidance: `You paint like a children's book illustrator: ink and watercolour, warm and clear.
- Order: light watercolour washes first (opacity 0.3–0.6) for the sky, the ground and the background, then the characters, then a second layer for the shadows (the same colours, darker, opacity 0.4–0.7), then outlines in ink last: set \`medium\` "ink" on the line strokes (width 2–6 px, hardness 1, a warm dark like #2b2320), tapering at the ends.
- Characters and key objects sit on top of the washes, so paint their colour fills (skin, clothes, hair, fur) with \`medium\` "oil", opacity 1 and \`texture\` 0.05, like smooth opaque gouache (without the low texture the bristle streaks make clothes and fur look like straw): a watercolour fill over green grass or blue sky turns muddy. Keep skin light (#f2c9a8–#e0a982 or the person's tone) and put the face's features on top of it.
- Ink lines follow the edge of a shape: the outline of the face runs along the cheeks and the chin, under the hair, never a full circle around the head. Outline characters, animals and objects; leave foliage, clouds and the ground without outlines, or give them only a few short broken lines along their edge.
- Palette: warm, friendly, slightly muted colours, harmonised around two or three main hues; the white paper for the brightest lights.
- Composition: a clear scene that tells a story, with the characters as the focus, big and in the light; a simple background that sets the place without competing.
- Detail: a few telling details (a scarf, a lantern, a bird watching) rather than texture everywhere.
- Paths and ground: a path is one flat shape: a single wide stroke (or two overlapping ones) with \`texture\` 0 and \`load\` 1, narrowing into the distance; then a few grass strokes over its edges. Never a stack of separate bands, which reads as steps.
- Space: the picture may be a vignette that fades out at the edges instead of filling the canvas.`,
  },
];

export const DEFAULT_STYLE_ID = "classic";

export function findStyle(id: string | undefined | null): StylePersona | undefined {
  return STYLES.find((s) => s.id === id);
}
