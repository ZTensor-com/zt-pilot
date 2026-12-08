import type { AddressInfo } from 'node:net';
import { buildApp } from '../server/app';
import { Service } from '../server/service';
import { readBuildInfo } from './build-info';

export interface RunningServer {
  origin: string;
  close(): Promise<void>;
}

/** The same server as `npm start`, on a random local port, answering only requests that carry the token. */
export async function startServer(options: { home: string; staticDir: string; token: string }): Promise<RunningServer> {
  const service = new Service({ home: options.home, githubClientId: process.env.ZT_PILOT_GITHUB_CLIENT_ID, defaultGithubClientId: readBuildInfo().githubClientId });
  const git = service.createGit();
  const app = buildApp(service, { staticDir: options.staticDir, token: options.token, git });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, close: async () => {
      git.close();
      await app.close();
    },
  };
}
