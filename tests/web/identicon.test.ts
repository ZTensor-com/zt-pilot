import { describe, expect, it } from 'vitest';
import { identicon } from '../../web/src/lib/identicon';

describe('identicon', () => {
  it('gives the same picture for the same name, every time', () => {
    expect(identicon('octo')).toEqual(identicon('octo'));
  });

  it('gives different pictures to different names', () => {
    const names = ['octo', 'cy', 'kanishkaran-ztensor', 'kanishkaranr', 'ada', 'bob', 'a', 'b'];
    const seen = new Set(names.map((n) => JSON.stringify(identicon(n))));
    expect(seen.size).toBe(names.length);
  });

  it('is a five by five grid that mirrors left to right, as GitHub’s are', () => {
    for (const name of ['octo', 'cy', 'x', 'kanishkaran-ztensor']) {
      const { cells } = identicon(name);
      expect(cells).toHaveLength(5);
      for (const row of cells) {
        expect(row).toHaveLength(5);
        expect(row[0]).toBe(row[4]);
        expect(row[1]).toBe(row[3]);
      }
    }
  });

  it('is never blank, and never solid', () => {
    for (const name of ['', ' ', 'a', 'zz', 'octo', 'ünïcode', '0', 'x'.repeat(200), ...Array.from({ length: 200 }, (_, i) => `user${i}`)]) {
      const filled = identicon(name).cells.flat().filter(Boolean).length;
      expect(filled).toBeGreaterThanOrEqual(6);
      expect(filled).toBeLessThanOrEqual(20);
    }
  });

  it('has a colour that is a valid hue and does not change with capital letters in the name', () => {
    expect(identicon('Octo')).toEqual(identicon('octo'));
    expect(identicon('octo').hue).toBeGreaterThanOrEqual(0);
    expect(identicon('octo').hue).toBeLessThan(360);
  });
});
