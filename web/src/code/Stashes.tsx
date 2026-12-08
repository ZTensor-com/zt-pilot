import { useState } from 'react';
import type { Stash } from '../../../shared/git';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useNow } from '../hooks';
import { formatAgo } from '../lib/format';
import { PromptDialog } from './Dialogs';
import { DiffView } from './DiffView';
import { useGitData, useSession } from './session';

export function Stashes() {
  const s = useSession();
  const now = useNow(60_000);
  const list = useGitData((g, id) => g.stashes(id));
  const [open, setOpen] = useState<number>();
  const [branching, setBranching] = useState<Stash>();
  const diff = useGitData(async (g, id) => (open === undefined ? null : g.stashDiff(id, open)), [open]);
  if (list.error && !list.data) return <ErrorBlock message={list.error} onRetry={list.reload} />;
  if (!list.data) return <SkeletonRows rows={3} label="Loading stashes" />;
  if (list.data.length === 0) return <Empty title="Nothing stashed">Stash sets your changes aside so you can switch branches with a clean folder, and brings them back later. Use Stash changes on the Changes tab.</Empty>;
  return (
    <div className="stashes">
      <ul className="stash-list">
        {list.data.map((st) => (
          <li key={st.sha} className={open === st.index ? 'stash stash--on' : 'stash'}>
            <button type="button" className="stash-pick" aria-pressed={open === st.index} onClick={() => setOpen(open === st.index ? undefined : st.index)}>
              <span className="stash-message">{st.message}</span>
              <span className="faint">{formatAgo(st.date, now)}</span>
            </button>
            <span className="stash-actions">
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'stash-apply', index: st.index })} aria-label={`Apply ${st.message}`}>
                Apply
              </button>
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'stash-apply', index: st.index, pop: true })} aria-label={`Apply and remove ${st.message}`}>
                Pop
              </button>
              <button type="button" className="btn btn--quiet" onClick={() => setBranching(st)} aria-label={`Make a branch from ${st.message}`}>
                Branch
              </button>
              <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'stash-drop', index: st.index })} aria-label={`Drop ${st.message}`}>
                Drop
              </button>
            </span>
          </li>
        ))}
      </ul>
      {open !== undefined && (
        <div className="stash-diff">
          {diff.error && <ErrorBlock message={diff.error} onRetry={diff.reload} />}
          {diff.data && <DiffView diff={diff.data} mode="readonly" />}
        </div>
      )}
      {branching && (
        <PromptDialog
          title="Make a branch from this stash"
          submit="Create and switch"
          fields={[{ name: 'name', label: 'Branch name' }]}
          onClose={() => setBranching(undefined)}
          onSubmit={(v) => {
            const index = branching.index;
            setBranching(undefined);
            void s.act({ type: 'stash-branch', index, name: v.name.trim() });
          }}
        />
      )}
    </div>
  );
}
