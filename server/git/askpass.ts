import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A tiny program Git runs when it needs a user name or password. It answers from environment variables that exist only
 * for the one command, and only for the host that was named, so a remote that redirects somewhere else gets nothing.
 */
const SCRIPT = `#!/bin/sh
# ZT Pilot sign-in helper for Git. The values come from the environment of one command.
host="$ZT_PILOT_ASKPASS_HOST"
[ -n "$host" ] || exit 1
case "$1" in
  *"//$host'"*|*"@$host'"*) ;;
  *) exit 1 ;;
esac
case "$1" in
  Username*) printf '%s\\n' "$ZT_PILOT_ASKPASS_USER" ;;
  Password*) printf '%s\\n' "$ZT_PILOT_ASKPASS_TOKEN" ;;
  *) exit 1 ;;
esac
`;

/** Writes the helper once per launch into the app's own folder and returns its path. */
export function installAskpass(home: string): string {
  const dir = join(home, 'bin');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'zt-pilot-askpass.sh');
  writeFileSync(file, SCRIPT, { mode: 0o700 });
  chmodSync(file, 0o700);
  return file;
}

/** The environment for one command that signs in as `user` with `token` on `host` (like "github.com" or "gitlab.com:8443"). */
export function askpassEnv(script: string, host: string, user: string, token: string): Record<string, string> {
  return {
    GIT_ASKPASS: script,
    GIT_TERMINAL_PROMPT: '0',
    ZT_PILOT_ASKPASS_HOST: host,
    ZT_PILOT_ASKPASS_USER: user,
    ZT_PILOT_ASKPASS_TOKEN: token,
  };
}

/** The host (with a port, if there is one) of an https remote, or null for ssh, a local folder, or anything else. */
export function httpsHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host : null;
  } catch {
    return null;
  }
}
