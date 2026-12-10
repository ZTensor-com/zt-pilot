import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { gitErrorReply, registerGitRoutes } from './git/routes';
import type { GitService } from './git/service';
import { Service, ServiceError } from './service';
import { tokensMatch } from './token';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const hostnameOf = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return undefined;
  }
};

const account = z.object({
  provider: z.enum(['github', 'gitlab']),
  token: z.string().min(1).max(600),
  baseUrl: z.string().max(300).optional(),
});
const watch = z.object({ accountId: z.string().min(1), repoIds: z.array(z.string().min(1)).min(1).max(500), watched: z.boolean() });
const clientId = z.object({ clientId: z.string().max(100) });

export interface AppOptions {
  staticDir?: string;
  /** When set, every /api request must carry it as a bearer token. The desktop app sets it; a plain browser run does not. */
  token?: string;
  /** The Git side. Only the desktop app passes it, so a plain browser run has no Git endpoints at all. */
  git?: GitService;
}

export function buildApp(service: Service, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });

  // The server holds the tokens, so it only talks to pages on this machine (and refuses a DNS-rebinding page).
  app.addHook('onRequest', async (request, reply) => {
    const host = hostnameOf(request.headers.host);
    if (!host || !LOCAL_HOSTS.has(host)) return reply.code(403).send({ error: 'This server only answers on this machine.' });
    if (options.token) {
      const path = request.url.split('?')[0];
      if (path === '/api' || path.startsWith('/api/')) {
        const given = /^Bearer (.+)$/.exec(String(request.headers.authorization ?? ''))?.[1];
        if (!tokensMatch(options.token, given)) return reply.code(401).send({ error: 'This request did not come from the ZT Pilot app.' });
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const origin = request.headers.origin;
      if (origin && !LOCAL_HOSTS.has(hostnameOf(origin) ?? '')) return reply.code(403).send({ error: 'That page is not allowed to change anything here.' });
      if (request.method !== 'DELETE' && !String(request.headers['content-type'] ?? '').startsWith('application/json')) {
        return reply.code(415).send({ error: 'Send JSON.' });
      }
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ServiceError) return reply.code(error.status).send({ error: error.message });
    const git = gitErrorReply(error);
    if (git) return reply.code(git.status).send(git.body);
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'That request is not in the shape the server expects.' });
    app.log.error(error);
    return reply.code(500).send({ error: 'Something went wrong on the server.' });
  });

  app.get('/api/state', async () => service.state(!!options.git));
  if (options.git) registerGitRoutes(app, options.git);
  app.post('/api/accounts', async (request, reply) => reply.code(201).send(await service.addAccount(account.parse(request.body))));
  app.delete('/api/accounts/:id', async (request, reply) => {
    service.removeAccount(z.object({ id: z.string() }).parse(request.params).id);
    return reply.code(204).send();
  });
  app.get('/api/accounts/:id/repos', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const { refresh } = z.object({ refresh: z.string().optional() }).parse(request.query);
    return service.repos(id, refresh === '1');
  });
  app.put('/api/watched', async (request, reply) => {
    const body = watch.parse(request.body);
    await service.setWatched(body.accountId, body.repoIds, body.watched);
    return reply.code(204).send();
  });
  app.get('/api/activity', async (request) => {
    const { refresh } = z.object({ refresh: z.string().optional() }).parse(request.query);
    return service.activity(refresh === '1');
  });
  app.get('/api/pulls', async (request) => {
    const { refresh } = z.object({ refresh: z.string().optional() }).parse(request.query);
    return service.pullRequests(refresh === '1');
  });
  app.get('/api/branches', async (request) => {
    const q = z.object({ account: z.string().min(1), repo: z.string().min(1), all: z.string().optional(), refresh: z.string().optional() }).parse(request.query);
    return service.branches(q.account, q.repo, { all: q.all === '1', refresh: q.refresh === '1' });
  });
  app.get('/api/run', async (request) => {
    const q = z.object({ account: z.string(), repo: z.string(), run: z.string() }).parse(request.query);
    return service.run(q.account, q.repo, q.run);
  });
  app.put('/api/settings/github-client-id', async (request, reply) => {
    await service.setGithubClientId(clientId.parse(request.body).clientId);
    return reply.code(204).send();
  });
  app.post('/api/auth/github/start', async (_request, reply) => reply.code(201).send(await service.startGithubSignIn()));
  app.get('/api/auth/github/:id', async (request) => service.checkGithubSignIn(z.object({ id: z.string() }).parse(request.params).id));

  const dist = options.staticDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/dist');
  if (fs.existsSync(dist)) {
    app.register(fastifyStatic, { root: dist });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
