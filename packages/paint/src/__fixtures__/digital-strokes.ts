/**
 * Strokes whose pixels were hashed with the brush engine before media effects
 * existed. `medium: "digital"` (the default) must keep reproducing them exactly.
 */
export const DIGITAL_FIXTURE_STROKES: unknown[][] = [
  [{ color: "#3366cc", width: 40, start: [20, 30], segments: [{ c1: [80, 0], c2: [120, 120], end: [180, 90] }] }],
  [{ shape: "flat", color: "#aa2200", opacity: 0.7, width: 60, widthEnd: 6, angle: 30, hardness: 0.6, start: [30, 150], segments: [{ end: [170, 60] }] }],
  [{ shape: "ellipse", color: "#118844", width: 90, aspect: 0.4, angle: 120, hardness: 0.2, start: [100, 100] }],
  [
    { shape: "square", color: "#ffcc00", width: 120, hardness: 0.8, start: [-10, 60], segments: [{ end: [210, 60] }] },
    { color: "#222222", opacity: 0.5, width: 8, widthEnd: 2, start: [10, 190], segments: [{ c1: [60, 100], c2: [140, 220], end: [195, 20] }] },
  ],
];
