import { useState } from 'react';
import type { Branch } from '../../../shared/git';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useNow } from '../hooks';
import { formatAgo } from '../lib/format';
import { PromptDialog } from './Dialogs';
import { useGitData, useSession } from './session';

type MergeMode = 'ff' | 'no-ff' | 'ff-only' | 'squash';
const MERGE_WORD: Record<MergeMode, string> = { ff: 'Fast-forward when possible', 'no-ff': 'Always make a merge commit', 'ff-only': 'Fast-forward only', squash: 'Squash into one change, not committed' };

export function Branches() {
  const s = useSession();
  const now = useNow(60_000);
  const branches = useGitData((g, id) => g.branches(id));
  const tags = useGitData((g, id) => g.tags(id));
  const [dialog, setDialog] = useState<{ kind: 'new-branch' } | { kind: 'rename'; branch: string } | { kind: 'new-tag' }>();
  const [merge, setMerge] = useState<MergeMode>('ff');
  const current = s.status?.branch ?? null;
  if (branches.error && !branches.data) return <ErrorBlock message={branches.error} onRetry={branches.reload} />;
  if (!branches.data) return <SkeletonRows rows={5} label="Loading branches" />;
  const local = branches.data.filter((b) => !b.remote);
  const remote = branches.data.filter((b) => b.remote);
  const close = () => setDialog(undefined);

  const localRow = (b: Branch) => (
    <tr key={b.name} className={b.current ? 'row--watched' : undefined}>
      <th scope="row">
        <span className="repo-name">
          <span className="measured">{b.name}</span>
          {b.current && <span className="tag tag--person">Current</span>}
        </span>
      </th>
      <td>
        {b.upstream ? (
          <span className="measured">
            {b.upstream}
            {b.gone ? ' (gone)' : b.ahead || b.behind ? ` · ${b.ahead} ahead, ${b.behind} behind` : ''}
          </span>
        ) : (
          <span className="faint">Not on a remote yet</span>
        )}
      </td>
      <td className="col-about">
        <span className="clip">{b.subject}</span>
        <span className="faint">{formatAgo(b.date, now)}</span>
      </td>
      <td className="actions">
        <button type="button" className="btn btn--quiet" disabled={b.current || s.busy} onClick={() => void s.act({ type: 'checkout', target: b.name })} aria-label={`Switch to ${b.name}`}>
          Switch
        </button>
        {!b.current && current && (
          <>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'merge', branch: b.name, mode: merge })} aria-label={`Merge ${b.name} into ${current}`}>
              Merge into current
            </button>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'rebase', onto: b.name })} aria-label={`Rebase ${current} onto ${b.name}`}>
              Rebase current onto it
            </button>
          </>
        )}
        <button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: 'rename', branch: b.name })} aria-label={`Rename ${b.name}`}>
          Rename
        </button>
        <button type="button" className="btn btn--quiet btn--danger" disabled={b.current || s.busy} onClick={() => void s.act({ type: 'branch-delete', name: b.name })} aria-label={`Delete ${b.name}`}>
          Delete
        </button>
      </td>
    </tr>
  );

  return (
    <div className="branches">
      <div className="toolbar toolbar--tight">
        <button type="button" className="btn btn--primary" onClick={() => setDialog({ kind: 'new-branch' })}>
          New branch
        </button>
        <label className="check">
          When merging
          <select value={merge} onChange={(e) => setMerge(e.target.value as MergeMode)} aria-label="How to merge">
            {(Object.keys(MERGE_WORD) as MergeMode[]).map((m) => (
              <option key={m} value={m}>
                {MERGE_WORD[m]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {local.length === 0 ? (
        <Empty title="No branches yet">A branch appears once the first commit is made.</Empty>
      ) : (
        <table className="branch-table">
          <thead>
            <tr>
              <th scope="col">Branch</th>
              <th scope="col">Remote</th>
              <th scope="col" className="col-about">
                Last commit
              </th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>{local.map(localRow)}</tbody>
        </table>
      )}

      <details className="fold">
        <summary>Branches on the remote ({remote.length})</summary>
        {remote.length === 0 ? (
          <p className="faint">Nothing fetched yet. Use Fetch above.</p>
        ) : (
          <ul className="plain-list">
            {remote.map((b) => (
              <li key={b.name} className="plain-row">
                <span className="measured">{b.name}</span>
                <span className="plain-actions">
                  <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'checkout', target: b.name })} aria-label={`Switch to ${b.name}`}>
                    Switch to it
                  </button>
                  <button
                    type="button"
                    className="btn btn--quiet btn--danger"
                    disabled={s.busy}
                    onClick={() => {
                      const at = b.name.indexOf('/');
                      void s.act({ type: 'remote-branch-delete', remote: b.name.slice(0, at), branch: b.name.slice(at + 1) });
                    }}
                    aria-label={`Delete ${b.name} on the remote`}
                  >
                    Delete on the remote
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>

      <section aria-label="Tags" className="tags-section">
        <div className="toolbar toolbar--tight">
          <h3 className="list-head">Tags</h3>
          <button type="button" className="btn" onClick={() => setDialog({ kind: 'new-tag' })}>
            New tag
          </button>
        </div>
        {tags.data?.length === 0 && <p className="faint">No tags.</p>}
        <ul className="plain-list">
          {tags.data?.map((t) => (
            <li key={t.name} className="plain-row">
              <span>
                <span className="measured">{t.name}</span> <span className="faint">{t.annotated ? 'annotated' : 'light'}</span> {t.subject && <span className="faint">{t.subject}</span>}
              </span>
              <span className="plain-actions">
                <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'checkout', target: t.name })} aria-label={`Check out ${t.name}`}>
                  Check out
                </button>
                <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'push-tag', remote: 'origin', tag: t.name })} aria-label={`Push ${t.name}`}>
                  Push to origin
                </button>
                <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'tag-delete', name: t.name })} aria-label={`Delete ${t.name}`}>
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      {dialog?.kind === 'new-branch' && (
        <PromptDialog
          title="New branch"
          submit="Create and switch"
          fields={[
            { name: 'name', label: 'Branch name' },
            { name: 'from', label: 'Start from (optional)', optional: true, placeholder: current ?? 'the current commit' },
          ]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'branch-create', name: v.name.trim(), ...(v.from.trim() ? { from: v.from.trim() } : {}) }))}
        />
      )}
      {dialog?.kind === 'rename' && (
        <PromptDialog
          title={`Rename ${dialog.branch}`}
          submit="Rename"
          fields={[{ name: 'to', label: 'New name', initial: dialog.branch }]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'branch-rename', from: dialog.branch, to: v.to.trim() }))}
        />
      )}
      {dialog?.kind === 'new-tag' && (
        <PromptDialog
          title="New tag on the current commit"
          submit="Create tag"
          fields={[
            { name: 'name', label: 'Tag name', placeholder: 'v1.0.0' },
            { name: 'message', label: 'Message (makes it an annotated tag)', optional: true },
          ]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'tag-create', name: v.name.trim(), ...(v.message.trim() ? { message: v.message.trim() } : {}) }))}
        />
      )}
    </div>
  );
}
