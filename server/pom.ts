/** The longest text taken as a version. Real ones are a few characters. */
const LONGEST = 100;

/**
 * The version a Maven pom.xml gives its project: the <version> directly under <project>, or the parent's when the
 * project has none of its own (Maven inherits it). A ${property} is filled in from <properties>, which is how
 * ${revision} versions work. Null when there is no usable version.
 *
 * This reads the file's structure rather than searching for the first <version>, because dependencies, plugins and
 * the parent all have one too and usually come first.
 */
export function pomVersion(xml: string): string | null {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const token = /<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|([^<]+)/g;

  const path: string[] = [];
  const properties = new Map<string, string>();
  let own: string | null = null;
  let parent: string | null = null;
  let buffer = '';

  for (let match = token.exec(text); match; match = token.exec(text)) {
    const [, closing, name, selfClosing, chars] = match;
    if (chars !== undefined) {
      buffer += chars;
    } else if (closing) {
      const where = path.join('/');
      const value = buffer.trim();
      if (where === 'project/version') own = value;
      else if (where === 'project/parent/version') parent = value;
      else if (path.length === 3 && path[0] === 'project' && path[1] === 'properties') properties.set(name, value);
      const at = path.lastIndexOf(name);
      if (at >= 0) path.length = at;
      buffer = '';
    } else if (!selfClosing) {
      path.push(name);
      buffer = '';
    }
  }

  const raw = own || parent;
  if (!raw) return null;
  let version = raw;
  for (let round = 0; round < 5 && version.includes('${'); round++) {
    version = version.replace(/\$\{([^}]+)\}/g, (whole, key: string) => properties.get(key) ?? whole);
  }
  return /^[^\s<>$]{1,100}$/.test(version) && version.length <= LONGEST ? version : null;
}
