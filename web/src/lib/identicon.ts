export interface Identicon {
  /** Five rows of five cells, mirrored left to right. */
  cells: boolean[][];
  /** 0 to 359, for the colour. */
  hue: number;
}

/** FNV-1a over the text, then mixed so that names that differ by a letter do not look alike. */
function hash(text: string, salt: number): number {
  let h = (0x811c9dc5 ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  for (const char of text) {
    h ^= char.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * A pattern made from a name, in the style GitHub gives people who have no picture: a symmetric five by five grid in one
 * colour. The same name always gives the same pattern, so it works without asking any server, and it is never blank.
 */
export function identicon(name: string): Identicon {
  const seed = name.trim().toLowerCase();
  for (let salt = 0; ; salt++) {
    const bits = hash(seed, salt);
    const cells: boolean[][] = [];
    let filled = 0;
    for (let row = 0; row < 5; row++) {
      const left = [0, 1, 2].map((col) => ((bits >>> (row * 3 + col)) & 1) === 1);
      const full = [left[0], left[1], left[2], left[1], left[0]];
      filled += full.filter(Boolean).length;
      cells.push(full);
    }
    // Too empty or too full looks like nothing: try the next variation of the same name.
    if ((filled >= 6 && filled <= 20) || salt > 50) return { cells, hue: hash(seed, 1000) % 360 };
  }
}
