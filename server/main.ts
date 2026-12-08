import { buildApp } from './app';
import { Service } from './service';
import { defaultHome } from './store';

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const port = Number(option('--port') ?? process.env.ZT_PILOT_PORT ?? 4750);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid --port');
  process.exit(1);
}

const service = new Service({ home: option('--home') ?? defaultHome(), githubClientId: option('--github-client-id') ?? process.env.ZT_PILOT_GITHUB_CLIENT_ID });

const app = buildApp(service);
app.listen({ host: '127.0.0.1', port }).then(
  () => console.log(`ZT Pilot API on http://127.0.0.1:${port}${service ? '' : ''}`),
  (error: NodeJS.ErrnoException) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Try --port <n>.` : error.message);
    process.exit(1);
  },
);
