// Bundles the Electron main process and its preload script into dist-electron/.
// Dependencies stay external: they load from node_modules at run time.
import { writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node22', packages: 'external', external: ['electron'], logLevel: 'info', sourcemap: false };

await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.mjs', format: 'esm' });
// A sandboxed preload cannot be a module, so it is CommonJS.
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs', format: 'cjs' });

// The release workflow may set a default GitHub OAuth client ID. It is public by design (a client secret never goes here).
const clientId = (process.env.ZT_PILOT_DEFAULT_GITHUB_CLIENT_ID ?? '').trim();
if (clientId && !/^[A-Za-z0-9._-]{8,64}$/.test(clientId)) throw new Error('ZT_PILOT_DEFAULT_GITHUB_CLIENT_ID does not look like a client ID.');
// What this build knows about itself. The release workflow sets these; a local build is unsigned and knows no repository.
const repository = (process.env.ZT_PILOT_REPOSITORY ?? '').trim();
if (repository && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('ZT_PILOT_REPOSITORY must look like owner/name.');
const info = { ...(clientId ? { githubClientId: clientId } : {}), signed: process.env.ZT_PILOT_SIGNED === 'true', ...(repository ? { repository } : {}) };
await writeFile('dist-electron/defaults.json', `${JSON.stringify(info)}\n`);
