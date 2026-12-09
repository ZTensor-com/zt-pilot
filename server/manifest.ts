import { pomVersion } from './pom';

/**
 * The files that can say what version a repository is at, in the order they are tried. pom.xml is first because it
 * was the first one asked for; a repository that has none of these simply has no version to show.
 */
export const SOURCES = ['pom.xml', 'package.json', 'gradle.properties', 'build.gradle.kts', 'build.gradle', 'Cargo.toml', 'pyproject.toml'] as const;
export type Source = (typeof SOURCES)[number];

const LONGEST = 100;
const LONGEST_LINE = 1000;
const usable = (value: unknown): string | null => (typeof value === 'string' && /^[^\s<>$]+$/.test(value) && value.length <= LONGEST ? value : null);
const linesOf = (text: string) => text.split(/\r?\n/).filter((line) => line.length <= LONGEST_LINE);

function packageJson(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? usable((parsed as Record<string, unknown>).version) : null;
  } catch {
    return null;
  }
}

function gradleProperties(text: string): string | null {
  for (const line of linesOf(text)) {
    const found = /^\s*version\s*[=:]\s*(\S+)\s*$/.exec(line);
    if (found) return usable(found[1]);
  }
  return null;
}

/** `version = "1.2.3"` or `version '1.2.3'` at the start of a line. Anything computed is not a version we can show. */
function buildGradle(text: string): string | null {
  for (const line of linesOf(text)) {
    const found = /^version\s*=?\s*(["'])([^"'\s$]+)\1\s*(?:\/\/.*)?$/.exec(line);
    if (found) return usable(found[2]);
  }
  return null;
}

/** The first `version = "…"` inside one of the named tables. `version.workspace = true` and a dynamic version are not text, so they give nothing. */
function tomlVersion(text: string, tables: string[]): string | null {
  let table = '';
  for (const raw of linesOf(text)) {
    const line = raw.trim();
    const header = /^\[([^\][]+)\]$/.exec(line);
    if (header) {
      table = header[1].trim();
      continue;
    }
    if (!tables.includes(table)) continue;
    const found = /^version\s*=\s*(["'])([^"'\s]+)\1\s*(?:#.*)?$/.exec(line);
    if (found) return usable(found[2]);
  }
  return null;
}

const SKIPPED = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'out', 'examples', 'example', 'test', 'tests', 'fixtures', 'fixture', 'samples', 'sample', 'third_party']);
const DEEPEST = 3;
const MOST_FILES = 5;

/**
 * From every path in a repository, the version files that look like the project's own, nearest the top first. Folders
 * that hold dependencies, build output, examples or tests are skipped, and so are hidden ones and anything below three folders.
 */
export function pickVersionFiles(paths: string[]): string[] {
  const found: { path: string; depth: number; rank: number }[] = [];
  for (const path of paths) {
    const parts = path.split('/');
    const rank = (SOURCES as readonly string[]).indexOf(parts[parts.length - 1]);
    const folders = parts.slice(0, -1);
    if (rank < 0 || folders.length > DEEPEST || folders.some((f) => f.startsWith('.') || SKIPPED.has(f.toLowerCase()))) continue;
    found.push({ path, depth: folders.length, rank });
  }
  found.sort((a, b) => a.depth - b.depth || a.rank - b.rank || a.path.localeCompare(b.path));
  return found.slice(0, MOST_FILES).map((f) => f.path);
}

/** The version a file says, or null when the file does not say one in a form that can be shown. Never throws. */
export function versionFrom(file: string, text: string): string | null {
  switch (file.slice(file.lastIndexOf('/') + 1)) {
    case 'pom.xml':
      return pomVersion(text);
    case 'package.json':
      return packageJson(text);
    case 'gradle.properties':
      return gradleProperties(text);
    case 'build.gradle':
    case 'build.gradle.kts':
      return buildGradle(text);
    case 'Cargo.toml':
      return tomlVersion(text, ['package', 'workspace.package']);
    case 'pyproject.toml':
      return tomlVersion(text, ['project', 'tool.poetry']);
    default:
      return null;
  }
}
