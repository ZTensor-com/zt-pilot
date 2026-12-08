import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actionSchema, perform } from './actions';
import * as advanced from './advanced';
import * as changes from './changes';
import { InvalidName } from './names';
import * as reads from './reads';
import { displayUrl } from './link';
import { NotARepository } from './repo';
import { GitError, explain } from './run';
import { NeedsConfirm } from './safety';
import { GitService, UnknownRepo } from './service';
import { pushPreview } from './workflows';

/** Turns an error from the Git side into the reply the page shows. Null for an error that is not ours. */
export function gitErrorReply(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (error instanceof NeedsConfirm) return { status: 409, body: { error: error.title, confirm: { title: error.title, detail: error.detail, typed: error.typed ?? null, preview: error.preview ?? null } } };
  if (error instanceof UnknownRepo) return { status: 404, body: { error: error.message } };
  if (error instanceof InvalidName || error instanceof NotARepository) return { status: 400, body: { error: error.message } };
  if (error instanceof GitError) return { status: 400, body: { error: explain(error), detail: { command: error.command, output: (error.stderr || error.stdout).slice(0, 20_000) } } };
  return null;
}

const id = z.object({ id: z.string().min(1) });
const num = (fallback: number) => z.coerce.number().int().min(0).max(100_000).default(fallback);
const flag = z.enum(['0', '1']).optional().transform((v) => v === '1');

/** The Git endpoints. They exist only when the desktop app started the server, with its token. */
export function registerGitRoutes(app: FastifyInstance, git: GitService): void {
  const repoOf = (params: unknown) => git.repo(id.parse(params).id);

  app.get('/api/git/info', async () => git.info());
  app.get('/api/git/repos', async () => git.list());
  app.post('/api/git/repos', async (request, reply) => reply.code(201).send(await git.add(z.object({ path: z.string().min(1).max(4096) }).parse(request.body).path)));
  app.post('/api/git/clone', async (request, reply) => {
    const body = z.object({ url: z.string().max(500), parent: z.string().max(4096), name: z.string().max(200).optional() }).parse(request.body);
    return reply.code(201).send(await git.clone(body));
  });
  app.post('/api/git/init', async (request, reply) => {
    const body = z.object({ path: z.string().max(4096), branch: z.string().max(200).optional() }).parse(request.body);
    return reply.code(201).send(await git.init(body));
  });
  app.delete('/api/git/repos/:id', async (request, reply) => {
    git.remove(id.parse(request.params).id);
    return reply.code(204).send();
  });
  app.put('/api/git/repos/:id/link', async (request) => git.setLink(id.parse(request.params).id, z.object({ accountId: z.string().nullable() }).parse(request.body).accountId));

  app.get('/api/git/repos/:id/version', async (request) => ({ version: await git.touch(id.parse(request.params).id) }));
  app.get('/api/git/repos/:id/status', async (request) => reads.status(await repoOf(request.params)));
  app.get('/api/git/repos/:id/log', async (request) => {
    const q = z.object({ limit: num(100), skip: num(0), ref: z.string().optional(), all: flag, path: z.string().optional(), search: z.string().max(200).optional(), author: z.string().max(200).optional() }).parse(request.query);
    return reads.log(await repoOf(request.params), q);
  });
  app.get('/api/git/repos/:id/commits/:sha', async (request) => {
    const { sha } = z.object({ sha: z.string() }).parse(request.params);
    return reads.commitDetail(await repoOf(request.params), sha);
  });
  app.get('/api/git/repos/:id/diff', async (request) => {
    const q = z.object({ staged: flag, path: z.string().optional(), untracked: flag }).parse(request.query);
    const repo = await repoOf(request.params);
    if (q.untracked && q.path) return reads.untrackedDiff(repo, q.path);
    return reads.diff(repo, { staged: q.staged, path: q.path });
  });
  app.get('/api/git/repos/:id/branches', async (request) => reads.branches(await repoOf(request.params)));
  app.get('/api/git/repos/:id/tags', async (request) => reads.tags(await repoOf(request.params)));
  app.get('/api/git/repos/:id/stashes', async (request) => reads.stashes(await repoOf(request.params)));
  app.get('/api/git/repos/:id/stashes/:index/diff', async (request) => reads.stashDiff(await repoOf(request.params), z.coerce.number().int().parse((request.params as { index: string }).index)));
  app.get('/api/git/repos/:id/remotes', async (request) => (await reads.remotes(await repoOf(request.params))).map((r) => ({ ...r, fetchUrl: displayUrl(r.fetchUrl), pushUrl: displayUrl(r.pushUrl) })));
  app.get('/api/git/repos/:id/reflog', async (request) => reads.reflog(await repoOf(request.params)));
  app.get('/api/git/repos/:id/blame', async (request) => {
    const q = z.object({ path: z.string(), ref: z.string().optional() }).parse(request.query);
    return reads.blame(await repoOf(request.params), q.path, q.ref);
  });
  app.get('/api/git/repos/:id/submodules', async (request) => reads.submodules(await repoOf(request.params)));
  app.get('/api/git/repos/:id/worktrees', async (request) => reads.worktrees(await repoOf(request.params)));
  app.get('/api/git/repos/:id/identity', async (request) => reads.identity(await repoOf(request.params)));
  app.get('/api/git/repos/:id/config', async (request) => advanced.readConfig(await repoOf(request.params)));
  app.get('/api/git/repos/:id/lfs', async (request) => advanced.lfsInfo(await repoOf(request.params)));
  app.get('/api/git/repos/:id/operations', async (request) => (await repoOf(request.params)).log());
  app.get('/api/git/repos/:id/runs', async (request) => git.runsByCommit(id.parse(request.params).id));
  app.get('/api/git/repos/:id/push-preview', async (request) => {
    const q = z.object({ remote: z.string().optional(), branch: z.string().optional() }).parse(request.query);
    return pushPreview(await repoOf(request.params), q);
  });
  app.get('/api/git/repos/:id/snapshots', async (request) => changes.listSnapshots(await repoOf(request.params)));
  app.get('/api/git/repos/:id/trash', async (request) => changes.listTrash(await repoOf(request.params)));
  app.get('/api/git/repos/:id/conflict', async (request) => advanced.conflictVersions(await repoOf(request.params), z.object({ path: z.string() }).parse(request.query).path));
  app.get('/api/git/repos/:id/rebase-plan', async (request) => advanced.rebasePlan(await repoOf(request.params), z.object({ onto: z.string() }).parse(request.query).onto));

  app.post('/api/git/repos/:id/do', async (request) => {
    const action = actionSchema.parse(request.body);
    const repo = await repoOf(request.params);
    const result = await perform(repo, action, { preview: (r, remote, branch) => pushPreview(r, { remote, branch }) });
    return { ok: true, version: repo.version, result: result ?? null };
  });
}
