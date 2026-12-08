import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ConflictVersions, FileState, StatusEntry } from '../../../shared/git';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { count } from '../lib/format';
import { DiffView, type PartialTarget } from './DiffView';
import { PromptDialog } from './Dialogs';
import { useGitData, useSession } from './session';

const STATE_WORD: Record<FileState, string> = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed', copied: 'Copied', typechange: 'Type changed', untracked: 'New', conflicted: 'Conflict' };

type Kind = 'staged' | 'unstaged' | 'conflict';
interface Selection {
  path: string;
  kind: Kind;
  untracked: boolean;
}

function FileName({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  return (
    <span className="file-name">
      <span className="file-base">{path.slice(slash + 1)}</span>
      {slash >= 0 && <span className="file-dir faint">{path.slice(0, slash)}</span>}
    </span>
  );
}

export function Changes() {
  const s = useSession();
  const st = s.status;
  const [selected, setSelected] = useState<Selection>();
  const [stashing, setStashing] = useState(false);
  const entries = st?.entries ?? [];
  const conflicts = entries.filter((e) => e.conflict);
  const staged = entries.filter((e) => !e.conflict && e.index);
  const unstaged = entries.filter((e) => !e.conflict && e.worktree);

  // Forget a selection whose file is no longer in its list.
  useEffect(() => {
    if (!selected) return;
    const list = selected.kind === 'conflict' ? conflicts : selected.kind === 'staged' ? staged : unstaged;
    if (!list.some((e) => e.path === selected.path)) setSelected(undefined);
  });

  const diff = useGitData(async (g, id) => (selected && selected.kind !== 'conflict' ? g.diff(id, { staged: selected.kind === 'staged', path: selected.path, untracked: selected.untracked }) : null), [selected?.path, selected?.kind, selected?.untracked]);

  if (!st) return s.statusError ? <ErrorBlock message={s.statusError} onRetry={() => void s.refresh()} /> : <SkeletonRows rows={5} label="Loading changes" />;

  const pick = (e: StatusEntry, kind: Kind) => setSelected({ path: e.path, kind, untracked: kind === 'unstaged' && e.worktree === 'untracked' });
  const discard = (paths: string[], includeStaged = false) => void s.act({ type: 'discard', paths, includeStaged });
  const partial = (path: string) => (file: { path: string }, hunk: number, target: PartialTarget, lines?: number[]) => void s.act({ type: 'partial', path: path || file.path, hunk, target, ...(lines ? { lines } : {}) });

  const row = (e: StatusEntry, kind: Kind) => {
    const word = kind === 'staged' ? STATE_WORD[e.index!] : kind === 'conflict' ? 'Conflict' : STATE_WORD[e.worktree!];
    const on = selected?.path === e.path && selected.kind === kind;
    return (
      <li key={`${kind}:${e.path}`} className={on ? 'file file--on' : 'file'}>
        <button type="button" className="file-pick" aria-pressed={on} onClick={() => pick(e, kind)} title={e.origPath ? `${e.origPath} → ${e.path}` : e.path}>
          <FileName path={e.path} />
          <span className="tag">{word}</span>
        </button>
        <span className="file-actions">
          {kind === 'staged' && (
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'unstage', paths: [e.path] })} aria-label={`Unstage ${e.path}`}>
              Unstage
            </button>
          )}
          {kind === 'unstaged' && (
            <>
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'stage', paths: [e.path] })} aria-label={`Stage ${e.path}`}>
                Stage
              </button>
              <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => discard([e.path])} aria-label={`Discard changes to ${e.path}`}>
                Discard
              </button>
            </>
          )}
        </span>
      </li>
    );
  };

  const nothing = entries.length === 0;
  return (
    <div className="changes">
      <div className="changes-side">
        <div className="changes-actions">
          <button type="button" className="btn" disabled={s.busy || nothing} onClick={() => setStashing(true)}>
            Stash changes
          </button>
        </div>
        {nothing && (
          <Empty title="No changes">
            The working folder matches the last commit.
            {st.ahead > 0 ? ` ${count(st.ahead, 'commit')} ${st.ahead === 1 ? 'is' : 'are'} ready to push.` : ''}
          </Empty>
        )}
        {conflicts.length > 0 && (
          <section aria-label="Conflicts">
            <h3 className="list-head">Conflicts ({conflicts.length})</h3>
            <ul className="files">{conflicts.map((e) => row(e, 'conflict'))}</ul>
          </section>
        )}
        {staged.length > 0 && (
          <section aria-label="Staged changes">
            <h3 className="list-head">
              Staged ({staged.length})
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'unstage-all' })}>
                Unstage all
              </button>
            </h3>
            <ul className="files">{staged.map((e) => row(e, 'staged'))}</ul>
          </section>
        )}
        {unstaged.length > 0 && (
          <section aria-label="Unstaged changes">
            <h3 className="list-head">
              Changes ({unstaged.length}){st.truncated && <span className="faint"> (showing the first {entries.length})</span>}
              <span className="list-head-actions">
                <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'stage-all' })}>
                  Stage all
                </button>
                <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => discard(unstaged.map((e) => e.path))}>
                  Discard all
                </button>
              </span>
            </h3>
            <ul className="files">{unstaged.map((e) => row(e, 'unstaged'))}</ul>
          </section>
        )}
        <CommitBox staged={staged.length} conflicts={conflicts.length} />
      </div>
      <div className="changes-main">
        {!selected && !nothing && <p className="faint diff-empty">Choose a file to see what changed.</p>}
        {selected?.kind === 'conflict' && <ConflictPane path={selected.path} />}
        {selected && selected.kind !== 'conflict' && (
          <>
            {diff.error && <ErrorBlock message={diff.error} onRetry={diff.reload} />}
            {diff.data === undefined && diff.loading && <SkeletonRows rows={4} label="Loading the diff" />}
            {diff.data && <DiffView diff={diff.data} mode={selected.kind === 'staged' ? 'staged' : 'unstaged'} busy={s.busy} onPartial={partial(selected.path)} />}
          </>
        )}
      </div>
      {stashing && (
        <PromptDialog
          title="Stash changes"
          submit="Stash"
          fields={[{ name: 'message', label: 'Note (optional)', optional: true, placeholder: 'What this work is' }]}
          onClose={() => setStashing(false)}
          onSubmit={(v) => {
            setStashing(false);
            void s.act({ type: 'stash-push', includeUntracked: true, ...(v.message.trim() ? { message: v.message.trim() } : {}) });
          }}
        />
      )}
    </div>
  );
}

function CommitBox({ staged, conflicts }: { staged: number; conflicts: number }) {
  const s = useSession();
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [signoff, setSignoff] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const identity = useGitData((g, id) => g.identity(id));

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    if (on && !message.trim()) {
      try {
        const [last] = await s.api.log(s.id, { limit: 1 });
        if (last) {
          const detail = await s.api.commit(s.id, last.sha);
          setMessage(`${detail.subject}${detail.body ? `\n\n${detail.body}` : ''}`);
        }
      } catch {
        /* Leave the box as it is. */
      }
    }
  };

  const commit = async () => {
    const done = await s.act({ type: 'commit', ...(message.trim() ? { message } : {}), amend, signoff, noVerify });
    if (done.ok) {
      setMessage('');
      setAmend(false);
    }
  };

  const unknown = identity.data && (!identity.data.name || !identity.data.email);
  const blocked = conflicts > 0 ? 'Resolve the conflicts first.' : !amend && staged === 0 ? 'Stage something to commit.' : !amend && !message.trim() ? 'Write a message.' : '';
  return (
    <form
      className="commit-box"
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) void commit();
      }}
    >
      <label htmlFor="commit-message" className="commit-label">
        Commit message
      </label>
      <textarea id="commit-message" rows={3} value={message} placeholder="Describe the change" onChange={(e) => setMessage(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={amend} onChange={(e) => void toggleAmend(e.target.checked)} />
        Amend the last commit
      </label>
      <details className="more-options">
        <summary>More options</summary>
        <label className="check">
          <input type="checkbox" checked={signoff} onChange={(e) => setSignoff(e.target.checked)} />
          Add a Signed-off-by line
        </label>
        <label className="check">
          <input type="checkbox" checked={noVerify} onChange={(e) => setNoVerify(e.target.checked)} />
          Skip the commit hooks
        </label>
      </details>
      {unknown && (
        <p className="field-error">
          Git does not know who you are, so it will refuse to commit. Set your name and email under <Link to="../more/settings">More, Settings</Link>.
        </p>
      )}
      <button type="submit" className="btn btn--primary" disabled={s.busy || !!blocked} title={blocked || undefined}>
        {amend ? 'Amend commit' : staged > 0 ? `Commit ${count(staged, 'file')}` : 'Commit'}
      </button>
      {blocked && staged + conflicts > 0 && <p className="faint commit-hint">{blocked}</p>}
    </form>
  );
}

/** One file in conflict: the two sides, and the three ways to settle it. */
function ConflictPane({ path }: { path: string }) {
  const s = useSession();
  const data = useGitData((g, id) => g.conflict(id, path), [path]);
  const [text, setText] = useState('');
  const [loadedFor, setLoadedFor] = useState('');
  const v: ConflictVersions | undefined = data.data;
  useEffect(() => {
    if (v && loadedFor !== v.path) {
      setText(v.working ?? '');
      setLoadedFor(v.path);
    }
  }, [v, loadedFor]);
  if (data.error) return <ErrorBlock message={data.error} onRetry={data.reload} />;
  if (!v) return <SkeletonRows rows={4} label="Loading the conflict" />;
  const side = (title: string, body: string | null) => (
    <div className="conflict-side">
      <h4>{title}</h4>
      {v.binary ? <p className="faint">A binary file.</p> : body === null ? <p className="faint">This file does not exist on this side.</p> : <pre className="conflict-text">{body}</pre>}
    </div>
  );
  const resolve = (use: 'current' | 'incoming' | 'deleted' | 'text') => void s.act({ type: 'resolve', path, resolution: use === 'text' ? { use, text } : { use } });
  const marked = /^(<<<<<<<|=======|>>>>>>>)/m.test(text);
  return (
    <div className="conflict">
      <h3>{path}</h3>
      <p className="faint">Both sides changed this file. Take one side whole, or write the result by hand.</p>
      <div className="conflict-sides">
        {side('Current: what is on this branch', v.current)}
        {side('Incoming: what is being brought in', v.incoming)}
      </div>
      <div className="conflict-actions">
        <button type="button" className="btn" disabled={s.busy} onClick={() => resolve(v.current === null ? 'deleted' : 'current')}>
          {v.current === null ? 'Keep it deleted' : 'Use the current side'}
        </button>
        <button type="button" className="btn" disabled={s.busy} onClick={() => resolve(v.incoming === null ? 'deleted' : 'incoming')}>
          {v.incoming === null ? 'Delete it' : 'Use the incoming side'}
        </button>
      </div>
      {!v.binary && (
        <div className="field">
          <label htmlFor="conflict-result">Result, as it will be saved</label>
          <textarea id="conflict-result" className="conflict-edit" rows={14} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          {marked && <p className="field-help">The text still has conflict markers (&lt;&lt;&lt;&lt;&lt;&lt;&lt; or =======). Remove them before you save.</p>}
          <button type="button" className="btn btn--primary" disabled={s.busy || marked} onClick={() => resolve('text')}>
            Save this result and mark it resolved
          </button>
        </div>
      )}
    </div>
  );
}
