import { z } from 'zod';
import * as advanced from './advanced';
import * as changes from './changes';
import type { GitRepo } from './repo';
import * as refs from './refs';
import type { PushPreview } from '../../shared/git';
import * as sync from './sync';

const confirm = { confirmed: z.boolean().optional(), typed: z.string().max(300).optional() };
const text = z.string().max(2000);
const name = z.string().max(300);
const paths = z.array(z.string().max(4096)).min(1).max(20_000);

/** Every change the Code view can make, as data. One route takes them all, so each is checked in one place. */
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stage'), paths }),
  z.object({ type: z.literal('unstage'), paths }),
  z.object({ type: z.literal('stage-all') }),
  z.object({ type: z.literal('unstage-all') }),
  z.object({ type: z.literal('partial'), path: z.string().max(4096), hunk: z.number().int().min(0), lines: z.array(z.number().int().min(0)).max(100_000).optional(), target: z.enum(['stage', 'unstage', 'discard']), ...confirm }),
  z.object({ type: z.literal('discard'), paths, includeStaged: z.boolean().optional(), ...confirm }),
  z.object({ type: z.literal('commit'), message: z.string().max(100_000).optional(), amend: z.boolean().optional(), signoff: z.boolean().optional(), allowEmpty: z.boolean().optional(), noVerify: z.boolean().optional(), ...confirm }),
  z.object({ type: z.literal('reset'), mode: z.enum(['soft', 'mixed', 'hard']), target: name, ...confirm }),
  z.object({ type: z.literal('restore-snapshot'), ref: name }),
  z.object({ type: z.literal('restore-trash'), id: name }),

  z.object({ type: z.literal('branch-create'), name, from: name.optional(), checkout: z.boolean().optional() }),
  z.object({ type: z.literal('checkout'), target: name, carry: z.boolean().optional() }),
  z.object({ type: z.literal('branch-rename'), from: name, to: name }),
  z.object({ type: z.literal('branch-delete'), name, ...confirm }),
  z.object({ type: z.literal('upstream'), branch: name, upstream: name.nullable() }),

  z.object({ type: z.literal('stash-push'), message: text.optional(), includeUntracked: z.boolean().optional(), keepIndex: z.boolean().optional(), paths: paths.optional() }),
  z.object({ type: z.literal('stash-apply'), index: z.number().int().min(0), pop: z.boolean().optional(), restoreIndex: z.boolean().optional() }),
  z.object({ type: z.literal('stash-drop'), index: z.number().int().min(0), ...confirm }),
  z.object({ type: z.literal('stash-branch'), index: z.number().int().min(0), name }),

  z.object({ type: z.literal('fetch'), remote: name.optional(), all: z.boolean().optional(), prune: z.boolean().optional(), tags: z.boolean().optional() }),
  z.object({ type: z.literal('pull'), strategy: z.enum(['ff-only', 'merge', 'rebase']).optional(), autostash: z.boolean().optional() }),
  z.object({ type: z.literal('push'), remote: name.optional(), branch: name.optional(), force: z.boolean().optional(), tags: z.boolean().optional(), ...confirm }),
  z.object({ type: z.literal('remote-branch-delete'), remote: name, branch: name, ...confirm }),
  z.object({ type: z.literal('push-tag'), remote: name, tag: name }),

  z.object({ type: z.literal('merge'), branch: name, mode: z.enum(['ff', 'no-ff', 'ff-only', 'squash']).optional(), message: text.optional() }),
  z.object({ type: z.literal('continue') }),
  z.object({ type: z.literal('skip') }),
  z.object({ type: z.literal('abort'), ...confirm }),
  z.object({ type: z.literal('rebase'), onto: name, autostash: z.boolean().optional(), ...confirm }),
  z.object({ type: z.literal('rebase-interactive'), onto: name, items: z.array(z.object({ action: z.enum(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop']), sha: z.string().max(64), message: z.string().max(100_000).optional() })).min(1).max(1000), ...confirm }),
  z.object({ type: z.literal('cherry-pick'), commits: z.array(z.string().max(64)).min(1).max(100), noCommit: z.boolean().optional() }),
  z.object({ type: z.literal('revert'), commit: z.string().max(64), noCommit: z.boolean().optional() }),
  z.object({ type: z.literal('resolve'), path: z.string().max(4096), resolution: z.discriminatedUnion('use', [z.object({ use: z.literal('current') }), z.object({ use: z.literal('incoming') }), z.object({ use: z.literal('deleted') }), z.object({ use: z.literal('text'), text: z.string().max(20_000_000) })]) }),

  z.object({ type: z.literal('tag-create'), name, target: name.optional(), message: text.optional(), force: z.boolean().optional() }),
  z.object({ type: z.literal('tag-delete'), name }),
  z.object({ type: z.literal('remote-add'), name, url: z.string().max(500) }),
  z.object({ type: z.literal('remote-remove'), name, ...confirm }),
  z.object({ type: z.literal('remote-rename'), from: name, to: name }),
  z.object({ type: z.literal('remote-url'), name, url: z.string().max(500) }),
  z.object({ type: z.literal('config'), key: name, value: z.string().max(300), scope: z.enum(['local', 'global']) }),

  z.object({ type: z.literal('submodule-update'), path: z.string().max(4096).optional() }),
  z.object({ type: z.literal('submodule-add'), url: z.string().max(500), path: z.string().max(4096) }),
  z.object({ type: z.literal('worktree-add'), path: z.string().max(4096), branch: name.optional(), create: z.boolean().optional() }),
  z.object({ type: z.literal('worktree-remove'), path: z.string().max(4096), force: z.boolean().optional(), ...confirm }),
  z.object({ type: z.literal('worktree-prune') }),
  z.object({ type: z.literal('lfs-track'), pattern: z.string().max(300), track: z.boolean() }),
  z.object({ type: z.literal('lfs-pull') }),
  z.object({ type: z.literal('ignore'), pattern: z.string().max(500) }),
  z.object({ type: z.literal('bisect-start'), bad: name, good: name }),
  z.object({ type: z.literal('bisect-mark'), mark: z.enum(['good', 'bad', 'skip']) }),
]);

export type Action = z.infer<typeof actionSchema>;

export interface ActionContext {
  /** What a push would start, so a push that starts workflows can ask first. */
  preview(repo: GitRepo, remote: string, branch: string): Promise<PushPreview>;
}

/** Runs one action. What it returns is sent back to the page: only things the page can show. */
export async function perform(repo: GitRepo, action: Action, ctx: ActionContext): Promise<unknown> {
  switch (action.type) {
    case 'stage':
      return changes.stage(repo, action.paths);
    case 'unstage':
      return changes.unstage(repo, action.paths);
    case 'stage-all':
      return changes.stageAll(repo);
    case 'unstage-all':
      return changes.unstageAll(repo);
    case 'partial':
      return changes.applyPartial(repo, action);
    case 'discard':
      return changes.discard(repo, action.paths, action);
    case 'commit':
      return changes.commit(repo, action);
    case 'reset':
      return changes.reset(repo, action.mode, action.target, action);
    case 'restore-snapshot':
      return changes.restoreSnapshot(repo, action.ref);
    case 'restore-trash':
      return { files: changes.restoreTrash(repo, action.id) };

    case 'branch-create':
      return refs.createBranch(repo, action.name, action);
    case 'checkout':
      return refs.checkout(repo, action.target, action);
    case 'branch-rename':
      return refs.renameBranch(repo, action.from, action.to);
    case 'branch-delete':
      return refs.deleteBranch(repo, action.name, action);
    case 'upstream':
      return refs.setUpstream(repo, action.branch, action.upstream);

    case 'stash-push':
      return refs.stashPush(repo, action);
    case 'stash-apply':
      return refs.stashApply(repo, action.index, action);
    case 'stash-drop':
      return refs.stashDrop(repo, action.index, action);
    case 'stash-branch':
      return refs.stashBranch(repo, action.index, action.name);

    case 'fetch':
      return sync.fetch(repo, action);
    case 'pull':
      return sync.pull(repo, action);
    case 'push':
      return sync.push(repo, { ...action, guard: ({ remote, branch }) => ctx.preview(repo, remote, branch) });
    case 'remote-branch-delete':
      return sync.deleteRemoteBranch(repo, action.remote, action.branch, action);
    case 'push-tag':
      return sync.pushTag(repo, action.remote, action.tag);

    case 'merge':
      return advanced.merge(repo, action.branch, action);
    case 'continue':
      return advanced.continueOperation(repo);
    case 'skip':
      return advanced.skipStep(repo);
    case 'abort':
      return advanced.abortOperation(repo, action);
    case 'rebase':
      return advanced.rebase(repo, action.onto, action);
    case 'rebase-interactive':
      return advanced.rebaseInteractive(repo, action.onto, action.items, action);
    case 'cherry-pick':
      return advanced.cherryPick(repo, action.commits, action);
    case 'revert':
      return advanced.revert(repo, action.commit, action);
    case 'resolve':
      return advanced.resolveConflict(repo, action.path, action.resolution);

    case 'tag-create':
      return advanced.createTag(repo, action.name, action);
    case 'tag-delete':
      return advanced.deleteTag(repo, action.name);
    case 'remote-add':
      return advanced.addRemote(repo, action.name, action.url);
    case 'remote-remove':
      return advanced.removeRemote(repo, action.name, action);
    case 'remote-rename':
      return advanced.renameRemote(repo, action.from, action.to);
    case 'remote-url':
      return advanced.setRemoteUrl(repo, action.name, action.url);
    case 'config':
      return advanced.setConfig(repo, action.key, action.value, action.scope);

    case 'submodule-update':
      return advanced.submoduleUpdate(repo, action.path);
    case 'submodule-add':
      return advanced.submoduleAdd(repo, action.url, action.path);
    case 'worktree-add':
      return advanced.addWorktree(repo, action);
    case 'worktree-remove':
      return advanced.removeWorktree(repo, action.path, action);
    case 'worktree-prune':
      return advanced.pruneWorktrees(repo);
    case 'lfs-track':
      return advanced.lfsTrack(repo, action.pattern, action.track);
    case 'lfs-pull':
      return advanced.lfsPull(repo);
    case 'ignore':
      return advanced.ignore(repo, action.pattern);
    case 'bisect-start':
      return advanced.bisectStart(repo, action.bad, action.good);
    case 'bisect-mark':
      return advanced.bisectMark(repo, action.mark);
  }
}
