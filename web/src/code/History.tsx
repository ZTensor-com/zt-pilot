import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Commit, RunOnCommit } from '../../../shared/git';
import type { RunStatus } from '../../../shared/types';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { StatusChip } from '../components/StatusChip';
import { useNow } from '../hooks';
import { count, formatAgo, formatMoment } from '../lib/format';
import { Dialog, PromptDialog } from './Dialogs';
import { DiffView } from './DiffView';
import { useGitData, useSession } from './session';

const ORDER: RunStatus[] = ['failed', 'running', 'waiting', 'queued', 'success', 'cancelled', 'skipped'];

/** The one status that stands for all the runs of a commit: the one that needs a look first. */
export function overall(runs: RunOnCommit[]): RunStatus {
  return ORDER.find((s) => runs.some((r) => r.status === s)) ?? 'skipped';
}

export const runLink = (r: RunOnCommit) => `/run?account=${encodeURIComponent(r.accountId)}&repo=${encodeURIComponent(r.repoId)}&run=${encodeURIComponent(r.id)}`;

export function RunsChip({ runs }: { runs: RunOnCommit[] | undefined }) {
  if (!runs?.length) return null;
  const status = overall(runs);
  const names = runs.map((r) => `${r.workflow}: ${r.status}`).join('\n');
  return (
    <Link to={runLink(runs[0])} className="runs-chip" title={names} aria-label={`${count(runs.length, 'run')}, ${status}`}>
      <StatusChip status={status} />
      {runs.length > 1 && <span className="faint">{runs.length}</span>}
    </Link>
  );
}

export function History() {
  const s = useSession();
  const now = useNow(30_000);
  const [limit, setLimit] = useState(100);
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string>();
  const log = useGitData((g, id) => g.log(id, { limit, all, ...(search.trim() ? { search: search.trim() } : {}) }), [limit, all, search]);

  if (log.error && !log.data) return <ErrorBlock message={log.error} onRetry={log.reload} />;
  if (!log.data) return <SkeletonRows rows={8} label="Loading history" />;
  const commits = log.data;
  return (
    <div className="history">
      <div className="history-list">
        <div className="toolbar toolbar--tight">
          <div className="field-search">
            <input type="search" aria-label="Search the history" placeholder="Search messages" value={search} onChange={(e) => (setSearch(e.target.value), setLimit(100))} />
          </div>
          <label className="check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            All branches
          </label>
        </div>
        {commits.length === 0 ? (
          <Empty title={search ? 'No commit matches' : 'No commits yet'}>{search ? 'Try other words.' : 'Make the first commit from the Changes tab.'}</Empty>
        ) : (
          <ul className="commits">
            {commits.map((c) => (
              <li key={c.sha} className={selected === c.sha ? 'commit commit--on' : 'commit'}>
                <button type="button" className="commit-pick" aria-pressed={selected === c.sha} onClick={() => setSelected(selected === c.sha ? undefined : c.sha)}>
                  <span className="commit-subject">{c.subject}</span>
                  <span className="commit-meta faint">
                    <span className="measured">{c.short}</span>
                    <span>{c.author}</span>
                    <span>{formatAgo(c.date, now)}</span>
                    {c.parents.length > 1 && <span className="tag">Merge</span>}
                  </span>
                  {c.refs.length > 0 && (
                    <span className="commit-refs">
                      {c.refs.map((r) => (
                        <span key={`${r.type}:${r.name}`} className={r.current ? 'tag tag--person' : 'tag'}>
                          {r.type === 'tag' ? `Tag ${r.name}` : r.name}
                        </span>
                      ))}
                    </span>
                  )}
                </button>
                <RunsChip runs={s.runs[c.sha]} />
              </li>
            ))}
          </ul>
        )}
        {commits.length >= limit && (
          <div className="more">
            <button type="button" className="btn" onClick={() => setLimit(limit + 100)} disabled={log.loading}>
              Show older commits
            </button>
          </div>
        )}
      </div>
      <div className="history-detail">{selected ? <CommitPane sha={selected} commit={commits.find((c) => c.sha === selected)} /> : <p className="faint diff-empty">Choose a commit to see what it changed.</p>}</div>
    </div>
  );
}

function CommitPane({ sha, commit }: { sha: string; commit?: Commit }) {
  const s = useSession();
  const detail = useGitData((g, id) => g.commit(id, sha), [sha]);
  const [dialog, setDialog] = useState<'branch' | 'tag' | 'reset' | 'rebase'>();
  const d = detail.data;
  const runs = s.runs[sha];
  if (detail.error && !d) return <ErrorBlock message={detail.error} onRetry={detail.reload} />;
  if (!d) return <SkeletonRows rows={4} label="Loading the commit" />;
  const close = () => setDialog(undefined);
  return (
    <div className="commit-pane">
      <h3 className="commit-title">{d.subject}</h3>
      {d.body && <pre className="commit-body">{d.body}</pre>}
      <dl className="commit-facts">
        <dt>Author</dt>
        <dd>
          {d.author} <span className="faint">{d.email}</span>
        </dd>
        <dt>Date</dt>
        <dd className="measured">{formatMoment(d.date)}</dd>
        <dt>Commit</dt>
        <dd className="measured">{d.sha}</dd>
        {d.parents.length > 0 && (
          <>
            <dt>{d.parents.length > 1 ? 'Parents' : 'Parent'}</dt>
            <dd className="measured">{d.parents.map((p) => p.slice(0, 7)).join(', ')}</dd>
          </>
        )}
        {runs?.length ? (
          <>
            <dt>Runs</dt>
            <dd className="commit-runs">
              {runs.map((r) => (
                <Link key={r.id} to={runLink(r)}>
                  {r.workflow} <StatusChip status={r.status as RunStatus} />
                </Link>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
      <div className="commit-actions" role="group" aria-label="Actions for this commit">
        <button type="button" className="btn" disabled={s.busy} onClick={() => void s.act({ type: 'checkout', target: sha })}>
          Check out
        </button>
        <button type="button" className="btn" onClick={() => setDialog('branch')}>
          New branch here
        </button>
        <button type="button" className="btn" onClick={() => setDialog('tag')}>
          Tag this commit
        </button>
        <button type="button" className="btn" disabled={s.busy} onClick={() => void s.act({ type: 'cherry-pick', commits: [sha] })}>
          Cherry-pick
        </button>
        <button type="button" className="btn" disabled={s.busy} onClick={() => void s.act({ type: 'revert', commit: sha })}>
          Revert
        </button>
        <button type="button" className="btn" onClick={() => setDialog('reset')}>
          Reset the branch to here
        </button>
        <button type="button" className="btn" onClick={() => setDialog('rebase')}>
          Rearrange commits since here
        </button>
        <button type="button" className="btn btn--quiet" onClick={() => void navigator.clipboard?.writeText(sha)}>
          Copy the hash
        </button>
      </div>
      <h4 className="list-head">{count(d.diff.files.length, 'file')} changed</h4>
      <DiffView diff={d.diff} mode="readonly" />
      {dialog === 'branch' && (
        <PromptDialog
          title="New branch from this commit"
          submit="Create and switch"
          fields={[{ name: 'name', label: 'Branch name' }]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'branch-create', name: v.name.trim(), from: sha }))}
        />
      )}
      {dialog === 'tag' && (
        <PromptDialog
          title="Tag this commit"
          submit="Create tag"
          fields={[
            { name: 'name', label: 'Tag name', placeholder: 'v1.0.0' },
            { name: 'message', label: 'Message (makes it an annotated tag)', optional: true },
          ]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'tag-create', name: v.name.trim(), target: sha, ...(v.message.trim() ? { message: v.message.trim() } : {}) }))}
        />
      )}
      {dialog === 'reset' && <ResetDialog target={sha} short={commit?.short ?? sha.slice(0, 7)} onClose={close} />}
      {dialog === 'rebase' && <RebaseDialog onto={sha} onClose={close} />}
    </div>
  );
}

function ResetDialog({ target, short, onClose }: { target: string; short: string; onClose: () => void }) {
  const s = useSession();
  const [mode, setMode] = useState<'soft' | 'mixed' | 'hard'>('mixed');
  const choices = [
    { value: 'soft' as const, label: 'Soft', note: 'Move the branch. Keep every change, staged.' },
    { value: 'mixed' as const, label: 'Mixed', note: 'Move the branch. Keep every change, not staged.' },
    { value: 'hard' as const, label: 'Hard', note: 'Move the branch and throw away changes in the working folder. A copy is saved first.' },
  ];
  return (
    <Dialog title={`Reset the branch to ${short}`} onClose={onClose}>
      <fieldset className="choices">
        <legend className="visually-hidden">How to reset</legend>
        {choices.map((c) => (
          <label key={c.value} className="choice">
            <input type="radio" name="reset-mode" checked={mode === c.value} onChange={() => setMode(c.value)} />
            <span>
              <strong>{c.label}</strong>
              <span className="faint"> {c.note}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="dialog-actions">
        <button type="button" className="btn btn--quiet" data-close onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={mode === 'hard' ? 'btn btn--danger' : 'btn btn--primary'}
          onClick={() => {
            onClose();
            void s.act({ type: 'reset', mode, target });
          }}
        >
          Reset
        </button>
      </div>
    </Dialog>
  );
}

type Step = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';
const STEP_WORD: Record<Step, string> = { pick: 'Keep', reword: 'Change message', edit: 'Stop to edit', squash: 'Squash into the one above', fixup: 'Squash, drop its message', drop: 'Remove' };

/** The plan of an interactive rebase: the commits since `onto`, oldest first, each with a step, and up and down to reorder. */
export function RebaseDialog({ onto, onClose }: { onto: string; onClose: () => void }) {
  const s = useSession();
  const plan = useGitData((g, id) => g.rebasePlan(id, onto), [onto]);
  const [items, setItems] = useState<{ sha: string; subject: string; action: Step; message: string }[]>();
  const rows = items ?? plan.data?.map((c) => ({ sha: c.sha, subject: c.subject, action: 'pick' as Step, message: c.subject }));
  const update = (i: number, patch: Partial<{ action: Step; message: string }>) => setItems((rows ?? []).map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) => {
    const next = [...(rows ?? [])];
    const to = i + by;
    if (to < 0 || to >= next.length) return;
    [next[i], next[to]] = [next[to], next[i]];
    setItems(next);
  };
  const go = async () => {
    onClose();
    await s.act({ type: 'rebase-interactive', onto, items: (rows ?? []).map((r) => ({ action: r.action, sha: r.sha, ...(r.action === 'reword' ? { message: r.message } : {}) })) });
  };
  return (
    <Dialog title="Rearrange the commits since this one" onClose={onClose} wide>
      <p className="dialog-body">Oldest first. Reorder them, change a message, squash some together, or remove one. Nothing changes until you start, and you can abort a rebase that goes wrong.</p>
      {plan.error && <p className="field-error">{plan.error}</p>}
      {!rows && <SkeletonRows rows={3} label="Loading the commits" />}
      {rows && rows.length === 0 && <p className="faint">There are no commits after this one on this branch.</p>}
      <ol className="plan">
        {rows?.map((r, i) => (
          <li key={r.sha} className="plan-row">
            <span className="plan-order">
              <button type="button" className="icon-btn" aria-label={`Move “${r.subject}” up`} disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" className="icon-btn" aria-label={`Move “${r.subject}” down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
            </span>
            <span className="plan-subject">
              <span className="measured">{r.sha.slice(0, 7)}</span> {r.subject}
            </span>
            <select aria-label={`What to do with “${r.subject}”`} value={r.action} onChange={(e) => update(i, { action: e.target.value as Step })}>
              {(Object.keys(STEP_WORD) as Step[]).map((k) => (
                <option key={k} value={k}>
                  {STEP_WORD[k]}
                </option>
              ))}
            </select>
            {r.action === 'reword' && <input className="plan-message" aria-label={`New message for “${r.subject}”`} value={r.message} onChange={(e) => update(i, { message: e.target.value })} />}
          </li>
        ))}
      </ol>
      <div className="dialog-actions">
        <button type="button" className="btn btn--quiet" data-close onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" disabled={!rows?.length} onClick={() => void go()}>
          Start rebase
        </button>
      </div>
    </Dialog>
  );
}
