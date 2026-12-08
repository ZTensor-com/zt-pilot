import { readFileSync } from 'node:fs';

/** What the build that made this app recorded about itself, in dist-electron/defaults.json. None of it is secret. */
export interface BuildInfo {
  /** A default GitHub OAuth client ID. */
  githubClientId?: string;
  /** True only when the release workflow had a signing certificate. macOS replaces a running app only if it is signed. */
  signed: boolean;
  /** "owner/name" of the GitHub repository the releases are published in. */
  repository?: string;
}

const CLIENT_ID = /^[A-Za-z0-9._-]{8,64}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/** Reads the recorded text, ignoring anything missing, broken or odd-looking: the app then behaves as an unsigned build that knows nothing. */
export function parseBuildInfo(text: string | undefined): BuildInfo {
  let raw: unknown;
  try {
    raw = text === undefined ? undefined : JSON.parse(text);
  } catch {
    raw = undefined;
  }
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const info: BuildInfo = { signed: value.signed === true };
  if (typeof value.githubClientId === 'string' && CLIENT_ID.test(value.githubClientId)) info.githubClientId = value.githubClientId;
  if (typeof value.repository === 'string' && REPOSITORY.test(value.repository)) info.repository = value.repository;
  return info;
}

/** `install`: download and replace itself. `page`: tell the person and open the release page. `none`: nothing useful can be offered. */
export function updateMode(info: BuildInfo): 'install' | 'page' | 'none' {
  if (info.signed) return 'install';
  return info.repository ? 'page' : 'none';
}

/** The page of one release, or the list of releases when the version is not one it would put in an address. */
export function releasePageUrl(info: BuildInfo, version: string): string | undefined {
  if (!info.repository) return undefined;
  const base = `https://github.com/${info.repository}/releases`;
  return VERSION.test(version) ? `${base}/tag/v${version.replace(/^v/, '')}` : base;
}

/** The recorded info of this build, read from the file the build script wrote next to the app's code. */
export function readBuildInfo(file: URL = new URL('./defaults.json', import.meta.url)): BuildInfo {
  try {
    return parseBuildInfo(readFileSync(file, 'utf8'));
  } catch {
    return parseBuildInfo(undefined);
  }
}
