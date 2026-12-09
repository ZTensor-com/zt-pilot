import type { AddressInfo } from 'node:net';
import { buildApp } from '../server/app';
import { Service } from '../server/service';
import { readBuildInfo } from './build-info';

export interface RunningServer {
  origin: string;
  close(): Promise<void>;
}

/**
 * The same server as `npm start`, answering only requests that carry the token. It listens on the port it is asked for,
 * and on any free one when that is taken. A page's saved settings (theme, notifications, saved views) belong to its
 * address, port included, so a port that changed on every launch made the app forget them each time.
 */
export async function startServer(options: { home: string; staticDir: string; token: string; port?: number }): Promise<RunningServer> {
  const service = new Service({ home: options.home, githubClientId: process.env.ZT_PILOT_GITHUB_CLIENT_ID, defaultGithubClientId: readBuildInfo().githubClientId });
  const git = service.createGit();
  const app = buildApp(service, { staticDir: options.staticDir, token: options.token, git });
  try {
    await app.listen({ host: '127.0.0.1', port: options.port ?? 0 });
  } catch (error) {
    if (!options.port || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await app.listen({ host: '127.0.0.1', port: 0 });
  }
  const { port } = app.server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, close: async () => {
      git.close();
      await app.close();
    },
  };
}
