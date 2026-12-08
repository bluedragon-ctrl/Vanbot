/**
 * How an artist draws people and animals. Each style persona (artist) picks
 * one approach; its guidance goes into the style block of the system prompt,
 * so the base prompt stays neutral and artists can draw figures differently.
 */
export type FigureApproach = "academic" | "naive" | "gestural" | "illustrator";

export const FIGURE_APPROACHES: readonly FigureApproach[] = ["academic", "naive", "gestural", "illustrator"];

export const FIGURE_GUIDANCE: Record<FigureApproach, string> = {
  academic: `You draw people and animals from observation, with correct proportions and modelled form.
- Size: make a person who is the subject big: a portrait head 300–450 px tall, a full figure 500–800 px. A head under ~120 px has room for no more than a suggestion of features.
- Proportions: a standing adult is about 7.5 heads tall: chin at 1 head, nipples at 2, navel at 3, crotch at 4 (the middle of the body), knees at 5.5–6. Shoulders are about 2 head-widths across (narrower for women and children; a child is 4–6 heads tall). Arms hang to mid-thigh, elbows at the waist. Seated, the figure is about 5.5 heads tall: the thighs run forward and are foreshortened, the knees come up, the lower legs go down to the floor.
- The head is an egg, narrower at the chin. The eyes sit halfway between the top of the skull and the chin, one eye-width apart; the bottom of the nose halfway between the eyes and the chin; the mouth a third of the way from the nose to the chin; the ears between the brow line and the bottom of the nose. Most of the skull is above and behind the eyes, so the hair begins well above them. Eyes are almond shapes (an upper lid line, a darker iris partly covered by the lid, a lower lid line), not circles with dots; draw the upper lid and the iris darkest. Leave the white of the eye small. The nose is mostly shadow: its underside and one side, plus the nostrils, not an outline. The mouth: the line between the lips is darkest; the upper lip is usually in shade, the lower lip lit with a shadow under it. The neck is as wide as the jaw at the ear, about half a head long, and slants forward from the shoulders into the back of the skull.
- Hair and beards are masses: one or a few broad strokes that wrap the skull (or the jaw) and follow its curve, with a lit side and a shadow side, then a few strokes in the direction of growth at the edges. Never a flat band on top of the head, and never hatching laid over the face.
- Build bodies from overlapping volumes, never from single lines or stick figures: ribcage (an egg), pelvis (a smaller block), limbs as tapered strokes as wide as the limb (thigh wider than calf, upper arm than forearm), narrowing at the joints. First a light gesture line through the whole body (the curve of the spine, the tilt of shoulders and hips, opposite to each other when standing on one leg), then the volumes along it. Hands are about the size of the face, feet a head long; suggest them with a mitten shape and a few fingers rather than leaving stumps or dots.
- Clothes hang from the shoulders and hips and fold at the joints; draw them as volumes around the body with a few folds, not as flat rectangles.
- Light the figure like any other form: a lit side and a shadow side on the face, neck and body, and a cast shadow on the ground (for a full figure). A head-and-shoulders portrait has no ground: model the face as planes (forehead, cheek, side of the nose, jaw) in two or three values, darkest where the head turns away from the light, and let the shoulders run off the bottom edge or fade out. Separate a dark figure from a dark background with a lighter background around it or a light edge on the figure.
- Animals: the same approach: overlapping masses for chest, belly and haunches, a head with a muzzle, legs as tapered strokes with visible joints (a dog's or horse's hind leg bends backwards at the hock), a tail that continues the line of the spine. Never an ellipse on four sticks.`,

  naive: `You draw people and animals the naive way: simple, friendly and full of character; charm matters more than accuracy.
- Size: figures are the heroes of the picture: big and in front, a full figure 300–600 px tall. Heads are big: about a quarter to a third of the figure's height.
- Shapes: build each figure from a few clear, simple shapes, each one stroke: a round or oval head (one stamp in skin colour), a torso as a rectangle, a trapezoid or a dress triangle, arms and legs as thick strokes (at least a quarter of the head width, never thin sticks), round mitten hands and small oval shoes pointing sideways. Outline the shapes afterwards in a darker colour.
- Faces: dot or small oval eyes (with a tiny white highlight), two soft rosy cheeks, a simple curved smile or a small open mouth, a nose as a dot or a small curve or left out. Hair is one bold coloured shape (a cap with a fringe, pigtails, a bun, curls as a cluster of circles), not single lines.
- Clothes: flat, bright colours with simple patterns (stripes, dots, little flowers, buttons).
- Poses: front view or profile, simple and readable: arms out, waving, holding hands, holding something big and clear (a balloon, a flower, a leash).
- Animals: a body as a rounded oval or egg, a round head with the animal's typical feature made big (long ears, a pointed snout, a mane, stripes, a curly tail), four sturdy legs, a friendly face. Each animal its own colour.`,

  gestural: `You draw people and animals gesturally: the pose, movement and light first, details only suggested.
- Gesture first: start each figure with one confident stroke along its line of action (the curve of the spine from head to the standing foot), then the tilt of the shoulders and the hips (opposite to each other when the weight is on one leg). Every figure leans, turns or moves a little; avoid stiff, symmetrical poses.
- Proportions: about 7–7.5 heads tall; heads small rather than big. Keep figures readable: a full figure that matters is at least 250 px tall; people in the distance can be tiny.
- Masses, not outlines: the body is a few broad strokes in the colour of the clothes, following the form (one for the torso, one or two for each limb as tapered strokes, narrowing at the joints); a lit side and a shadow side. Hands and feet are a single dab each.
- Heads: one or two dabs (a lit side and a shadow side) and a mass of hair; features only as shadows (eye sockets, under the nose and chin), unless the instruction asks for a portrait. A portrait gets a big head (300–450 px), features in the right places (eyes halfway down the head, nose halfway between the eyes and the chin, mouth a third of the way below the nose) and is modelled in a few broad planes, not drawn in outlines.
- Distance: a figure far away is one vertical dab for the body, a smaller dab for the head and a short shadow; a crowd is a rhythm of such dabs of different heights and colours.
- Edges: lost and found. Let parts of the figure dissolve into the background and keep the sharpest edges and contrast where the light hits.
- Animals: the same way: the line of the spine, a mass for the chest and one for the haunches, a head with its muzzle, legs as quick tapered strokes with the joints bent (a dog's or horse's hind leg bends backwards at the hock), the tail continuing the spine.`,

  illustrator: `You draw people and animals like a picture-book illustrator: stylised, expressive and clear.
- Size: the characters are the stars: a full figure 400–700 px tall, a portrait head 300–450 px.
- Proportions: stylised: adults 5–6 heads tall, children 3–4, with large heads and expressive faces; shoulders, hands and feet simplified but present (mitten hands with a thumb, or four fingers).
- Construction: the head as a circle with a jaw below it; the eyes on a line at or slightly below the middle of the head, large and expressive (an almond or oval with a dark pupil and a white highlight, eyebrows that show the mood); a small nose; a mouth that shows the emotion. Bodies are simple volumes (a bean for the torso, tapered limbs with clear elbows and knees) along a clear line of action.
- Pose and expression tell the story: a clear silhouette that reads at a glance, a slightly exaggerated pose (lean into a walk, arms out in surprise), the character looking at what matters.
- Rendering: flat colour fills first, then one shadow tone on the side away from the light (a darker, cooler version of each colour; a hard or slightly soft edge), a few highlights (hair, eyes, nose), and last confident outlines (width 3–6 px, a dark colour like #2b2320, tapering at the ends) around the shapes. Do not outline every inner detail; a few inner lines (folds, fingers) are enough.
- Hair is a shape with a few inner lines, not a mass of single strands.
- Animals: appealing and stylised: a big head, the animal's typical features made clear (ears, snout, whiskers, tail), a simple, readable silhouette, the same fills, shadow and outlines as the people.`,
};
