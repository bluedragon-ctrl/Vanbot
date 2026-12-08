// Minimal typings for the parts of bezier-js v6 that VanBot uses
// (the package ships no type declarations).
declare module "bezier-js" {
  export interface BezierPoint {
    x: number;
    y: number;
    t?: number;
  }
  export class Bezier {
    constructor(...coords: number[]);
    /** Arc length of the curve (Legendre-Gauss quadrature). */
    length(): number;
    /** Lookup table of `steps + 1` points, evenly spaced in t. */
    getLUT(steps?: number): BezierPoint[];
    get(t: number): BezierPoint;
  }
}
