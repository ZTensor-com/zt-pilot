import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import type { InProgress } from '../../../shared/git';
import { useApp } from '../context';
import { count } from '../lib/format';
import { pullRequestUrl } from '../lib/remote';
import { Branches } from './Branches';
import { Changes } from './Changes';
import { PromptDialog } from './Dialogs';
import { RunsChip, History } from './History';
import { More } from './More';
import { OperationLog } from './OperationLog';
import { useGitData, useSession } from './session';
import { Stashes } from './Stashes';

const PULL_KEY = 'zt-pilot.pull-strategy';
type Strategy = 'ff-only' | 'merge' | 'rebase';
const readStrategy = (): Strategy => {
  try {
    const v = localStorage.getItem(PULL_KEY);
    return v === 'merge' || v === 'rebase' ? v : 'ff-only';
  } catch {
    return 'ff-only';
  }
};

const PROGRESS_WORD: Record<InProgress, string> = { merge: 'A merge is in progress', rebase: 'A rebase is in progress', 'cherry-pick': 'A cherry-pick is in progress', revert: 'A revert is in progress', bisect: 'A search for a bug is in progress' };

export function RepoView() {
  const s = useSession();
  const { state } = useApp();
  const st = s.status;
  const [log, setLog] = useState(false);
  const [newBranch, setNewBranch] = useState(false);
  const [strategy, setStrategy] = useState<Strategy>(readStrategy);
  const [details, setDetails] = useState(false);
  const branches = useGitData((g, id) => g.branches(id));
  const remotes = useGitData((g, id) => g.remotes(id));
  const account = state?.accounts.find((a) => a.id === s.repo.link.accountId);
  const conflicts = st?.entries.filter((e) => e.conflict).length ?? 0;
  const changes = st?.entries.length ?? 0;

  const setPull = (value: Strategy) => {
    setStrategy(value);
    try {
      localStorage.setItem(PULL_KEY, value);
    } catch {
      /* The choice just is not remembered. */
    }
  };

  /** Push says first what it would start. Only a push that starts workflows needs a click on that. */
  const push = async () => {
    const preview = await s.api.pushPreview(s.id).catch(() => null);
    if (preview && preview.workflows.length > 0) {
      const title = preview.toDefaultBranch ? `Push to the main branch (${preview.branch}) and start workflows?` : 'This push starts workflows.';
      const answer = await s.ask({ title, detail: '', typed: null, preview });
      if (!answer) return;
      await s.act({ type: 'push', confirmed: true });
    } else await s.act({ type: 'push' });
  };

  // The pull request page is only useful once the commits are there to see: pushed, on a branch other than the main one.
  const upstreamRemote = st?.upstream?.slice(0, Math.max(0, st.upstream.indexOf('/')));
  const remote = remotes.data?.find((r) => r.name === upstreamRemote);
  const pullRequest = st?.branch && st.upstream && st.ahead === 0 && !['main', 'master'].includes(st.branch) && remote ? pullRequestUrl(remote.pushUrl || remote.fetchUrl, st.branch) : null;
  const tipRuns = st?.head ? s.runs[st.head] : undefined;
  const link = s.repo.link;
  return (
    <div className="repo">
      <header className="repo-head">
        <div className="repo-title">
          <h1>{s.repo.name}</h1>
          <span className="measured faint repo-path">{s.repo.path}</span>
          <span className="repo-tools">
            <button type="button" className="btn btn--quiet" onClick={() => void window.ztPilot?.reveal(s.repo.path)} disabled={!window.ztPilot}>
              Show in Finder
            </button>
            <button type="button" className="btn btn--quiet" aria-pressed={log} onClick={() => setLog(!log)}>
              What ZT Pilot ran
            </button>
          </span>
        </div>
        <p className="repo-link faint">
          {account ? (
            <>
              {link.fullName} on {link.host}, signed in as <span className="person">{account.login}</span>.
            </>
          ) : link.candidates.length > 1 ? (
            <>
              Which account owns {link.fullName}?{' '}
              <select aria-label="Account for this repository" value="" onChange={(e) => e.target.value && void s.api.link(s.id, e.target.value).then(s.reloadRepos)}>
                <option value="">Choose one</option>
                {link.candidates.map((id) => (
                  <option key={id} value={id}>
                    {state?.accounts.find((a) => a.id === id)?.login ?? id}
                  </option>
                ))}
              </select>
            </>
          ) : link.fullName ? (
            <>
              {link.fullName} on {link.host} is not linked to a signed-in account, so its runs are not shown. <Link to="/settings/accounts">Sign in</Link>
            </>
          ) : link.remote ? (
            <>This repository's remote is not on a site ZT Pilot knows.</>
          ) : (
            <>This repository has no remote yet. Add one under More, Remotes.</>
          )}
        </p>

        <div className="repo-bar">
          {st && (
            <label className="branch-pick">
              <span className="visually-hidden">Branch</span>
              <select
                value={st.branch ?? '__detached__'}
                disabled={s.busy}
                onChange={(e) => {
                  if (e.target.value === '__new__') setNewBranch(true);
                  else void s.act({ type: 'checkout', target: e.target.value });
                }}
              >
                {st.detached && <option value="__detached__">Detached at {st.head?.slice(0, 7)}</option>}
                {!st.hasCommits && st.branch && <option value={st.branch}>{st.branch}</option>}
                {branches.data
                  ?.filter((b) => !b.remote)
                  .map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                <option value="__new__">New branch…</option>
              </select>
            </label>
          )}
          {st && (
            <span className="sync-state faint" role="status">
              {st.upstream ? (st.ahead || st.behind ? `${st.ahead} ahead, ${st.behind} behind ${st.upstream}` : `Up to date with ${st.upstream}`) : st.branch ? 'Not on a remote yet' : ''}
            </span>
          )}
          {tipRuns && (
            <span className="tip-run">
              <span className="faint">Latest run</span> <RunsChip runs={tipRuns} />
            </span>
          )}
          <span className="sync-actions">
            <button type="button" className="btn" disabled={s.busy || !st} onClick={() => void s.act({ type: 'fetch', all: true })}>
              Fetch
            </button>
            <span className="split">
              <button type="button" className="btn" disabled={s.busy || !st?.upstream} title={st?.upstream ? undefined : 'This branch is not tracking a remote branch yet'} onClick={() => void s.act({ type: 'pull', strategy })}>
                Pull{st && st.behind > 0 ? ` (${st.behind})` : ''}
              </button>
              <select aria-label="How to pull" value={strategy} onChange={(e) => setPull(e.target.value as Strategy)}>
                <option value="ff-only">Fast-forward only</option>
                <option value="merge">Merge</option>
                <option value="rebase">Rebase</option>
              </select>
            </span>
            <button type="button" className="btn btn--primary" disabled={s.busy || !st?.branch || !st.hasCommits} onClick={() => void push()}>
              Push{st && st.ahead > 0 ? ` (${st.ahead})` : ''}
            </button>
            {pullRequest && (
              <a className="btn" href={pullRequest} target="_blank" rel="noreferrer" title="Opens the page on the provider's site, where you write the pull request">
                Open pull request
              </a>
            )}
          </span>
        </div>
      </header>

      {st?.inProgress && (
        <div className="banner banner--progress" role="status">
          <strong>{PROGRESS_WORD[st.inProgress]}</strong>
          {st.step && st.step.total > 0 ? `, step ${st.step.current} of ${st.step.total}` : ''}.{' '}
          {conflicts > 0 ? `${count(conflicts, 'file')} ${conflicts === 1 ? 'needs' : 'need'} your decision on the Changes tab.` : st.inProgress === 'bisect' ? 'Mark commits good or bad under More, Find a bug.' : 'Nothing is in conflict. You can continue.'}
          <span className="banner-actions">
            {st.inProgress !== 'bisect' && (
              <button type="button" className="btn" disabled={s.busy || conflicts > 0} onClick={() => void s.act({ type: 'continue' })}>
                Continue
              </button>
            )}
            {(st.inProgress === 'rebase' || st.inProgress === 'cherry-pick' || st.inProgress === 'revert') && (
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'skip' })}>
                Skip this step
              </button>
            )}
            <button type="button" className="btn btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'abort' })}>
              Abort
            </button>
          </span>
        </div>
      )}

      {s.problem && (
        <div className="banner banner--bad" role="alert">
          <span>{s.problem.message}</span>
          <span className="banner-actions">
            {s.problem.detail && (
              <button type="button" className="btn btn--quiet" aria-expanded={details} onClick={() => setDetails(!details)}>
                {details ? 'Hide what Git said' : 'Show what Git said'}
              </button>
            )}
            <button type="button" className="btn btn--quiet" onClick={s.clearProblem}>
              Dismiss
            </button>
          </span>
          {details && s.problem.detail && (
            <pre className="problem-detail">
              {s.problem.detail.command}
              {'\n\n'}
              {s.problem.detail.output}
            </pre>
          )}
        </div>
      )}

      <nav className="subtabs" aria-label="Repository">
        <NavLink to="changes">Changes{changes > 0 ? ` (${changes})` : ''}</NavLink>
        <NavLink to="history">History</NavLink>
        <NavLink to="branches">Branches</NavLink>
        <NavLink to="stashes">Stashes</NavLink>
        <NavLink to="more">More</NavLink>
      </nav>
      <div className="repo-body">
        <Routes>
          <Route index element={<Navigate to="changes" replace />} />
          <Route path="changes" element={<Changes />} />
          <Route path="history" element={<History />} />
          <Route path="branches" element={<Branches />} />
          <Route path="stashes" element={<Stashes />} />
          <Route path="more/*" element={<More />} />
        </Routes>
      </div>
      {log && <OperationLog onClose={() => setLog(false)} />}
      {newBranch && (
        <PromptDialog
          title="New branch"
          submit="Create and switch"
          fields={[{ name: 'name', label: 'Branch name' }]}
          onClose={() => setNewBranch(false)}
          onSubmit={(v) => (setNewBranch(false), void s.act({ type: 'branch-create', name: v.name.trim() }))}
        />
      )}
    </div>
  );
}
