import type { Medium, Paper } from "@vanbot/paint";

/**
 * How to paint with each medium: technique only (stroke values, layering
 * order, fixing and erasing, the medium's natural palette). What to paint and
 * how the picture should look comes from the artist (styles.ts); the prompt
 * joins one artist with one medium. What each medium looks like is in the
 * base prompt's list of media (MEDIUM_PARAMS descriptions), so a guide does
 * not repeat it.
 */
export interface MediumGuide {
  /** Technique guidance added to the system prompt. */
  guidance: string;
  /** Paper the medium is drawn on unless the artist, server or person sets one. Unset = smooth. */
  paper?: Paper;
}

/** Shared by the dry drawing media (charcoal, pencil). */
const DRY_DRAWING = `- Pressure: the pigment catches on the peaks of the paper, so light marks (low opacity, soft edges) break into speckles of white paper and only firm marks give full, deep tone. A hard or thin stroke's opacity is the pressure (low = a light, grainy mark; 0.8–1 = full, dark tone); a soft (hardness ≤ 0.3), wide (≥ 60 px) stroke is a smudge, smooth tone whose opacity is how dark it is. Lines thinner than 2 px or fainter than opacity 0.5 barely read: give rain, ripples and fine accents width 2–3 and opacity 0.6–1.
- Tone is built from many strokes, never flat fills. Hatching is the exception to "no regular rows": its lines are parallel, but vary their length, spacing and start points a little so the group does not look ruled, and let groups follow the form.
- Light: there is no white pigment; leave the paper white for the lightest parts and highlights.
- Erasing: lift out with \`erase\`: true strokes, soft (hardness 0.2–0.5) and shaped to the area, then redraw over it; never a hard square or rectangle (it leaves a blank box over the drawing). Opacity 0.7–1 removes the marks; 0.3–0.6 only lightens them, like a kneaded eraser. A highlight lifted out of dark tone needs opacity 0.7–1 to read.`;

export const MEDIUM_GUIDES: Record<Medium, MediumGuide> = {
  digital: {
    guidance: `- Opacity and hardness behave exactly as set; opaque strokes cover anything, so you can work in any order and correct freely. Fix by painting over; \`erase\` only to get back to the bare canvas.
- Texture, where the artist wants it, has to be painted: many small strokes in related colours.`,
  },
  oil: {
    guidance: `Oil also stands in for gouache and acrylic.
- Opaque: light over dark covers, so you can correct freely: fix by painting over, in the colours around the flaw. Erase (\`erase\`: true) only to scrape an area back to the bare canvas, to restart a form from scratch or where the canvas should show. Start with an opaque underpainting of the big areas (opacity 1), then work on top with smaller strokes; glazes at low opacity over dry paint deepen shadows and add atmosphere.
- Bristle streaks follow the path, so the stroke direction shows: follow the form (horizontal for water, curving along a hill, radiating for grass and foliage). \`color2\` streaks a second colour into the same stroke.
- Smooth, flat areas (a sky in flat bands, a path, a field, a poster-like fill, smooth clothes): lower \`texture\` to 0–0.15 and keep \`load\` 1, or the streaks look like straw. A long stroke with low \`load\` breaks up at its end; for even areas keep \`load\` high or use shorter strokes.`,
  },
  dry: {
    guidance: `- Covers well at opacity 1 and full \`load\`, but never perfectly evenly: the grain always shows. For solid areas overlap several strokes.
- Low \`load\` breaks the end of a stroke into dry streaks: good for bark, grass, rocks, weathered wood and rough ground.
- Lighter colours can go over darker ones; highlights last. Fix by painting over; erase (\`erase\`: true) only to clear an area back to the bare canvas.
- Outlines and small marks read best with hardness 0.8–1.`,
    paper: "cold",
  },
  watercolor: {
    guidance: `- Glazes: watercolour only darkens what is under it, even at opacity 1, so overlapping washes get darker and it cannot cover or fix earlier paint. Keep most washes at opacity 0.2–0.6 and build darker areas by layering a few; keep the first washes light. A subject that must stand out needs a stronger layer (opacity 0.6–0.9).
- Order: light to dark. Plan the light parts (a white building, sunlit walls, foam, highlights) and paint around them, or wash them in their light colour first: a light colour over a darker wash disappears. Never paint white: leave the paper showing. Small light accents on dark paint at the end may use \`medium\` "oil" (opaque, like gouache) on those strokes; paint them last, after the washes around them. Only near-white watercolour still covers a little.
- Darks: glazes add up fast. Paint a dark area with one or two washes of the right mixed colour at opacity 0.5–0.7 rather than stacking many layers, which turns muddy and near-black; and do not glaze complementary colours over each other (violet over brown, red over green) unless you want grey.
- Fixing: watercolour cannot cover a mistake, so lift it: \`erase\`: true strokes shaped to the area, soft (hardness 0.2–0.5) so the edge fades, at opacity 0.8–1 to remove paint or 0.3–0.6 to lighten a wash that got too dark; then repaint it with fresh washes. Lifting also brings back white paper for highlights.
- Edges: soft washes (hardness 0–0.3) that overlap their neighbours let the colours run into each other instead of leaving bands with paper between them; hardness 0.6–1 gives crisp edges.
- Wet-in-wet: drop colour into a wash while it is wet: in the same \`paint\` call, after the wash, with \`wet\`: true (clouds into a wet sky, soft distant trees, reflections, mist, a glow). It bleeds softly into the wash and stops where the wet area ends. Strokes without \`wet\`, and anything painted in a later call, keep crisp edges: use them for details.`,
    paper: "cold",
  },
  ink: {
    guidance: `- Strokes are deliberate: one confident movement per mark, tapered with \`widthEnd\` smaller than \`width\` for calligraphic lines. Place marks with intent. To correct one, erase it (\`erase\`: true, a little larger than the mark, hardness 0.5–0.8) and place it again; never cover ink with white paint.
- Low \`load\` makes a stroke break up into dry, broken edges (rocks, bark, rough ground).
- Pen lines: width 2–4 px, hardness 1, opacity 0.8–1.
- Tone: ink washes are low-opacity (0.15–0.5), soft (hardness 0–0.3) strokes of dark ink or greys, for shadows, mist and distance. For the most fluid washes use \`medium\` "watercolor" on those strokes; ink strokes with \`wet\`: true bleed into watercolour laid earlier in the same call.
- Natural palette: black and greys. Coloured inks work too: the same technique in the artist's colours, kept clear and not too many.`,
  },
  pastel: {
    guidance: `- The paper grain lightens pastel: give base layers that fill areas or the main subject opacity 0.7–1, or they fade away; layer lighter strokes (0.3–0.7) on top.
- Pastel covers: light over dark works, so highlights go last. Fix by painting over; erase (\`erase\`: true) only to clear an area back to the paper.
- Blend by overlapping wide, soft (hardness 0–0.3) strokes of in-between colours; details with smaller, firmer strokes (hardness 0.6–1).`,
    paper: "cold",
  },
  charcoal: {
    guidance: `- Tone: wide strokes (40–150 px) are the side of the stick, for masses of tone; wide, soft strokes (hardness 0–0.3, opacity 0.2–0.5) of mid-grey smudge them into soft transitions. Hard strokes (hardness 0.7–1) are fresh marks with grainy edges.
- Lines: from thin (3 px) to the broad side of the stick (~150 px); contour lines are 3–12 px wide, and pressure (opacity 0.5–1) sets their weight.
${DRY_DRAWING}
- Natural palette: black and greys (#151515 to #9a9a9a) on the white paper. If the artist's palette is colourful, set down the values in greys and add colour sparingly and muted, like coloured charcoal or conté (sepia #7a4a32, sanguine #a0522d, muted blues and greens); never bright, even fills.`,
    paper: "cold",
  },
  pencil: {
    guidance: `- Lines: width 1.5–4 px, hardness 0.8–1; opacity 0.3–0.5 for light lines, 0.7–1 for firm ones.
- Tone: hatching is groups of 6–20 parallel strokes (width 2–4, opacity 0.5–0.85) a few px apart; cross-hatching at another angle makes it darker. Soft, blended tone is a few wide (20–60 px), soft (hardness 0–0.3) strokes at opacity 0.2–0.4, like graphite smudged with a finger.
${DRY_DRAWING}
- Natural palette: graphite greys (#2a2a2a for the darkest accents, #555555–#888888 for most lines, #aaaaaa for the lightest tones). If the artist's palette or the instruction is colourful, use coloured pencils: the same technique in the artist's colours, a little muted, building colour by layering hatching of related hues.`,
    paper: "cold",
  },
};
