/** Small numeric and colour helpers shared by the brush engines (internal). */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Smoothstep of t, clamped to 0..1 first. */
export const smoothstep = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

/** "#rrggbb" to [r, g, b] (0..255). */
export function parseHex(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A tiny LRU cache: `get(key, make)` returns the cached value or makes, stores and returns it. */
export function lru<V>(size: number) {
  const m = new Map<string, V>();
  return (key: string, make: () => V): V => {
    let v = m.get(key);
    if (v !== undefined) {
      m.delete(key); // refresh LRU position
    } else {
      v = make();
      if (m.size >= size) m.delete(m.keys().next().value!);
    }
    m.set(key, v);
    return v;
  };
}
