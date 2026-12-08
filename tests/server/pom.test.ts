import { describe, expect, it } from 'vitest';
import { pomVersion } from '../../server/pom';

const pom = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0">\n${body}\n</project>`;

describe('pomVersion', () => {
  it('reads the version of the project', () => {
    expect(pomVersion(pom('<modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId><version>1.4.2</version>'))).toBe('1.4.2');
  });

  it('keeps a SNAPSHOT suffix', () => {
    expect(pomVersion(pom('<version>2.0.0-SNAPSHOT</version>'))).toBe('2.0.0-SNAPSHOT');
  });

  it('is not fooled by the version of a parent, a dependency or a plugin that comes first', () => {
    const body = `
      <parent><groupId>p</groupId><artifactId>p</artifactId><version>9.9.9</version></parent>
      <dependencies><dependency><artifactId>x</artifactId><version>3.3.3</version></dependency></dependencies>
      <build><plugins><plugin><version>7.7.7</version></plugin></plugins></build>
      <artifactId>a</artifactId>
      <version>1.0.0</version>`;
    expect(pomVersion(pom(body))).toBe('1.0.0');
  });

  it('inherits the parent version when the project has none of its own', () => {
    expect(pomVersion(pom('<parent><version>5.1.0</version></parent><artifactId>a</artifactId>'))).toBe('5.1.0');
  });

  it('fills in a ${property} from the properties, as with ${revision}', () => {
    expect(pomVersion(pom('<version>${revision}</version><properties><revision>3.2.1</revision></properties>'))).toBe('3.2.1');
  });

  it('gives nothing for a property it cannot find', () => {
    expect(pomVersion(pom('<version>${nowhere}</version>'))).toBeNull();
  });

  it('ignores a version that is commented out', () => {
    expect(pomVersion(pom('<!-- <version>0.0.1</version> --><version>1.1.1</version>'))).toBe('1.1.1');
  });

  it('trims whitespace around the number', () => {
    expect(pomVersion(pom('<version>\n   1.2.3\n  </version>'))).toBe('1.2.3');
  });

  it.each([['', 'empty'], ['not xml at all', 'text'], [pom('<artifactId>a</artifactId>'), 'no version anywhere'], ['<project><version></version></project>', 'blank version'], ['<project><version>1.0', 'cut off']])('gives nothing for %s (%s)', (text) => {
    expect(pomVersion(text)).toBeNull();
  });

  it('does not take a version longer than a version could be', () => {
    expect(pomVersion(pom(`<version>${'1'.repeat(200)}</version>`))).toBeNull();
  });

  describe('a hostile file', () => {
    const quick = (xml: string) => {
      const started = performance.now();
      const result = pomVersion(xml);
      return { result, ms: performance.now() - started };
    };

    it('does not spend quadratic time on tags that never close', () => {
      const { result, ms } = quick(`<project>${'<a '.repeat(60_000)}`);
      expect(result).toBeNull();
      expect(ms).toBeLessThan(500);
    });

    it('does not spend quadratic time on comments or CDATA that never close', () => {
      expect(quick(`<project><version>1.0.0</version>${'<!--'.repeat(60_000)}`).ms).toBeLessThan(500);
      expect(quick(`<project><version>1.0.0</version>${'<![CDATA['.repeat(30_000)}`).ms).toBeLessThan(500);
    });

    it('does not spend quadratic time on deep nesting or closing tags that match nothing', () => {
      expect(quick(`<project>${'<a>'.repeat(40_000)}${'</b>'.repeat(40_000)}`).ms).toBeLessThan(500);
      expect(quick(`<project>${'<a>'.repeat(40_000)}${'</a>'.repeat(40_000)}`).ms).toBeLessThan(500);
    });

    it('still reads the version when it comes after a deeply nested section', () => {
      expect(pomVersion(pom(`<build>${'<x>'.repeat(30)}${'</x>'.repeat(30)}</build><version>6.6.6</version>`))).toBe('6.6.6');
    });

    it('does not spend quadratic time on ${ that never closes', () => {
      expect(quick(pom(`<version>${'${'.repeat(40)}</version>`)).ms).toBeLessThan(500);
    });

    it('does not let ${property} references multiply into a huge string', () => {
      const big = 'x'.repeat(100_000);
      const xml = pom(`<version>${'${p}'.repeat(30_000)}</version><properties><p>${big}</p></properties>`);
      const { result, ms } = quick(xml);
      expect(result).toBeNull();
      expect(ms).toBeLessThan(500);
    });

    it('does not let properties that refer to each other grow a version past its limit', () => {
      const xml = pom('<version>${a}</version><properties><a>${b}${b}${b}</a><b>${c}${c}${c}</b><c>${d}${d}${d}</c><d>${e}${e}${e}</d><e>1.0</e></properties>');
      expect(pomVersion(xml)).toBeNull();
    });
  });
});

