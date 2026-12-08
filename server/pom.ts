/** The longest text taken as a version, or as the value of a property it refers to. Real ones are a few characters. */
const LONGEST = 100;

/** How many levels of elements are followed: project, then properties or parent, then one more. */
const MAX_TRACKED = 3;

/**
 * Cuts out every `open ... close` span, keeping what is inside when `keepInside` is set. A span that never closes
 * runs to the end of the text. Done with indexOf so a file full of unclosed openers is still read in one pass, which
 * a lazy regex would not do (each opener would search the rest of the file again).
 */
function cutSpans(text: string, open: string, close: string, keepInside: boolean): string {
  let at = text.indexOf(open);
  if (at < 0) return text;
  const out: string[] = [];
  let from = 0;
  while (at >= 0) {
    out.push(text.slice(from, at));
    const end = text.indexOf(close, at + open.length);
    if (end < 0) return out.join('');
    if (keepInside) out.push(text.slice(at + open.length, end));
    from = end + close.length;
    at = text.indexOf(open, from);
  }
  out.push(text.slice(from));
  return out.join('');
}

/**
 * The version a Maven pom.xml gives its project: the <version> directly under <project>, or the parent's when the
 * project has none of its own (Maven inherits it). A ${property} is filled in from <properties>, which is how
 * ${revision} versions work. Null when there is no usable version.
 *
 * This reads the file's structure rather than searching for the first <version>, because dependencies, plugins and
 * the parent all have one too and usually come first.
 */
export function pomVersion(xml: string): string | null {
  const text = cutSpans(cutSpans(xml, '<!--', '-->', false), '<![CDATA[', ']]>', true);
  // The attribute part cannot contain a "<", so a tag that never closes ends at the next "<" and every character is
  // looked at a bounded number of times.
  const token = /<(\/?)([A-Za-z_][\w.:-]*)[^<>]*?(\/?)>|([^<]+)/g;

  // Only the top of the tree matters (project, parent, properties and their children). Anything deeper is counted,
  // not recorded, so nesting or stray closing tags cost the same however many there are.
  const path: string[] = [];
  let deeper = 0;
  const properties = new Map<string, string>();
  let own: string | null = null;
  let parent: string | null = null;
  let buffer = '';

  for (let match = token.exec(text); match; match = token.exec(text)) {
    const [, closing, name, selfClosing, chars] = match;
    if (chars !== undefined) {
      buffer += chars;
    } else if (closing) {
      const where = path.length <= MAX_TRACKED ? path.join('/') : '';
      const value = buffer.trim();
      if (where === 'project/version') own = value;
      else if (where === 'project/parent/version') parent = value;
      else if (path.length === 3 && path[0] === 'project' && path[1] === 'properties' && value.length <= LONGEST) properties.set(name, value);
      if (deeper > 0) deeper--;
      else if (path[path.length - 1] === name) path.pop();
      buffer = '';
    } else if (!selfClosing) {
      if (path.length < MAX_TRACKED) path.push(name);
      else deeper++;
      buffer = '';
    }
  }

  const raw = own || parent;
  if (!raw || raw.length > LONGEST) return null;
  let version = raw;
  // Each round can only grow the text by what the properties hold, and it is checked after every round, so a chain of
  // properties that refer to each other cannot multiply into something huge.
  for (let round = 0; round < 5 && version.includes('${'); round++) {
    version = version.replace(/\$\{([^}]{1,100})\}/g, (whole, key: string) => properties.get(key) ?? whole);
    if (version.length > LONGEST) return null;
  }
  return /^[^\s<>$]+$/.test(version) ? version : null;
}
