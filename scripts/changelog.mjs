// Release notes come from CHANGELOG.md, so what is written there is what the release says.
//
//   node scripts/changelog.mjs 0.1.1     prints the notes for that version, or exits 1 when there are none
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The text under the "## [version]" heading of a changelog, up to the next "## " heading. Null when there is no such
 * heading or nothing under it. The version is compared as text, so 0.1.1 does not match 0.1.10 and a pattern in it
 * means nothing.
 * @param {string} changelog
 * @param {string} version
 * @returns {string | null}
 */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = (line) => {
    const match = /^##\s+\[?([^\]\s]+)\]?(?:\s.*)?$/.exec(line);
    return match ? match[1] : null;
  };
  const start = lines.findIndex((line) => heading(line) === version);
  if (start < 0) return null;
  let end = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  if (end < 0) end = lines.length;
  const notes = lines.slice(start + 1, end).join('\n').trim();
  return notes || null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const version = (process.argv[2] ?? '').replace(/^v/, '');
  const notes = version ? releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version) : null;
  if (!notes) {
    console.error(`CHANGELOG.md has no notes for version "${version}". Add a "## [${version}]" section before releasing.`);
    process.exit(1);
  }
  console.log(notes);
}
