import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useNow } from '../hooks';
import { formatAgo, formatMoment } from '../lib/format';
import { PromptDialog } from './Dialogs';
import { useGitData, useSession } from './session';

const SECTIONS = [
  ['remotes', 'Remotes'],
  ['undo', 'Undo'],
  ['reflog', 'Reflog'],
  ['submodules', 'Submodules'],
  ['worktrees', 'Working folders'],
  ['lfs', 'Large files'],
  ['bisect', 'Find a bug'],
  ['settings', 'Settings'],
] as const;

export function More() {
  return (
    <div className="more-layout">
      <nav className="more-nav" aria-label="More">
        {SECTIONS.map(([path, label]) => (
          <NavLink key={path} to={path}>
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="more-main">
        <Routes>
          <Route index element={<Navigate to="remotes" replace />} />
          <Route path="remotes" element={<Remotes />} />
          <Route path="undo" element={<Undo />} />
          <Route path="reflog" element={<Reflog />} />
          <Route path="submodules" element={<Submodules />} />
          <Route path="worktrees" element={<Worktrees />} />
          <Route path="lfs" element={<Lfs />} />
          <Route path="bisect" element={<Bisect />} />
          <Route path="settings" element={<GitSettings />} />
        </Routes>
      </div>
    </div>
  );
}

function Head({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="section-head">
      <h2>{title}</h2>
      {children && <p className="lead">{children}</p>}
    </div>
  );
}

function Remotes() {
  const s = useSession();
  const remotes = useGitData((g, id) => g.remotes(id));
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'rename' | 'url'; name: string; url: string }>();
  const close = () => setDialog(undefined);
  return (
    <>
      <Head title="Remotes">The other copies of this repository that you fetch from and push to.</Head>
      <div className="toolbar toolbar--tight">
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'add' })}>
          Add a remote
        </button>
      </div>
      {remotes.error && <ErrorBlock message={remotes.error} onRetry={remotes.reload} />}
      {remotes.data?.length === 0 && <Empty title="No remotes">This repository is only on this machine. Add a remote to push it somewhere.</Empty>}
      <ul className="plain-list">
        {remotes.data?.map((r) => (
          <li key={r.name} className="plain-row">
            <span>
              <strong>{r.name}</strong> <span className="measured faint">{r.fetchUrl}</span>
            </span>
            <span className="plain-actions">
              <button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: 'rename', name: r.name, url: r.fetchUrl })} aria-label={`Rename ${r.name}`}>
                Rename
              </button>
              <button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: 'url', name: r.name, url: r.fetchUrl })} aria-label={`Change the address of ${r.name}`}>
                Change address
              </button>
              <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'remote-remove', name: r.name })} aria-label={`Remove ${r.name}`}>
                Remove
              </button>
            </span>
          </li>
        ))}
      </ul>
      {dialog?.kind === 'add' && (
        <PromptDialog
          title="Add a remote"
          submit="Add"
          fields={[
            { name: 'name', label: 'Name', initial: remotes.data?.length ? '' : 'origin' },
            { name: 'url', label: 'Address', placeholder: 'https://github.com/owner/name.git' },
          ]}
          onClose={close}
          onSubmit={(v) => (close(), void s.act({ type: 'remote-add', name: v.name.trim(), url: v.url.trim() }))}
        />
      )}
      {dialog?.kind === 'rename' && (
        <PromptDialog title={`Rename ${dialog.name}`} submit="Rename" fields={[{ name: 'to', label: 'New name', initial: dialog.name }]} onClose={close} onSubmit={(v) => (close(), void s.act({ type: 'remote-rename', from: dialog.name, to: v.to.trim() }))} />
      )}
      {dialog?.kind === 'url' && (
        <PromptDialog title={`Address of ${dialog.name}`} submit="Save" fields={[{ name: 'url', label: 'Address', initial: dialog.url }]} onClose={close} onSubmit={(v) => (close(), void s.act({ type: 'remote-url', name: dialog.name, url: v.url.trim() }))} />
      )}
    </>
  );
}

function Undo() {
  const s = useSession();
  const now = useNow(60_000);
  const snaps = useGitData((g, id) => g.snapshots(id));
  const trash = useGitData((g, id) => g.trash(id));
  return (
    <>
      <Head title="Undo">Before ZT Pilot throws work away, it keeps a copy. They are listed here and kept for a while.</Head>
      <h3 className="list-head">Saved copies of changes</h3>
      {snaps.data?.length === 0 && <p className="faint">None. A copy is made when you discard changes or reset hard.</p>}
      <ul className="plain-list">
        {snaps.data?.map((x) => (
          <li key={x.ref} className="plain-row">
            <span>
              {x.message} <span className="faint">{formatAgo(x.date, now)}</span>
            </span>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'restore-snapshot', ref: x.ref })} aria-label={`Put back ${x.message}`}>
              Put these changes back
            </button>
          </li>
        ))}
      </ul>
      <h3 className="list-head">Files moved out of the way</h3>
      {trash.data?.length === 0 && <p className="faint">None. New files you discard are moved into the .git folder, not deleted.</p>}
      <ul className="plain-list">
        {trash.data?.map((b) => (
          <li key={b.id} className="plain-row">
            <span>
              {b.files.length} {b.files.length === 1 ? 'file' : 'files'}: <span className="measured">{b.files.slice(0, 3).join(', ')}{b.files.length > 3 ? ', …' : ''}</span> <span className="faint">{formatAgo(b.date, now)}</span>
            </span>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'restore-trash', id: b.id })}>
              Put the files back
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Reflog() {
  const s = useSession();
  const log = useGitData((g, id) => g.reflog(id));
  return (
    <>
      <Head title="Reflog">Everywhere this repository's current branch has been, including commits no branch points at now. Pick one to get back to it.</Head>
      {log.error && <ErrorBlock message={log.error} onRetry={log.reload} />}
      {!log.data && !log.error && <SkeletonRows rows={5} label="Loading the reflog" />}
      {log.data?.length === 0 && <Empty title="Nothing recorded yet" />}
      <ul className="plain-list">
        {log.data?.map((e) => (
          <li key={e.selector} className="plain-row">
            <span className="reflog-row">
              <span className="measured">{e.sha.slice(0, 7)}</span> {e.message} <span className="faint measured">{formatMoment(e.date)}</span>
            </span>
            <span className="plain-actions">
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'checkout', target: e.sha })} aria-label={`Check out ${e.sha.slice(0, 7)}`}>
                Check out
              </button>
              <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'branch-create', name: `recovered-${e.sha.slice(0, 7)}`, from: e.sha, checkout: false })} aria-label={`Keep ${e.sha.slice(0, 7)} on a new branch`}>
                Keep on a new branch
              </button>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Submodules() {
  const s = useSession();
  const list = useGitData((g, id) => g.submodules(id));
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Head title="Submodules">Other repositories that live inside this one.</Head>
      <div className="toolbar toolbar--tight">
        <button type="button" className="btn" disabled={s.busy || !list.data?.length} onClick={() => void s.act({ type: 'submodule-update' })}>
          Download and update all
        </button>
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          Add a submodule
        </button>
      </div>
      {list.data?.length === 0 && <Empty title="No submodules" />}
      <ul className="plain-list">
        {list.data?.map((m) => (
          <li key={m.path} className="plain-row">
            <span>
              <span className="measured">{m.path}</span> <span className="faint">{m.state === 'ok' ? 'up to date' : m.state === 'uninitialized' ? 'not downloaded' : m.state === 'modified' ? 'on a different commit' : 'in conflict'}</span>
            </span>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'submodule-update', path: m.path })} aria-label={`Update ${m.path}`}>
              Update
            </button>
          </li>
        ))}
      </ul>
      {adding && (
        <PromptDialog
          title="Add a submodule"
          submit="Add"
          fields={[
            { name: 'url', label: 'Repository address' },
            { name: 'path', label: 'Folder inside this repository', placeholder: 'vendor/name' },
          ]}
          onClose={() => setAdding(false)}
          onSubmit={(v) => (setAdding(false), void s.act({ type: 'submodule-add', url: v.url.trim(), path: v.path.trim() }))}
        />
      )}
    </>
  );
}

function Worktrees() {
  const s = useSession();
  const list = useGitData((g, id) => g.worktrees(id));
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Head title="Working folders">More than one folder for the same repository, each on its own branch, so you can switch tasks without stashing.</Head>
      <div className="toolbar toolbar--tight">
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          Add a working folder
        </button>
        <button type="button" className="btn" disabled={s.busy} onClick={() => void s.act({ type: 'worktree-prune' })}>
          Clean up missing ones
        </button>
      </div>
      <ul className="plain-list">
        {list.data?.map((w, i) => (
          <li key={w.path} className="plain-row">
            <span>
              <span className="measured">{w.path}</span> <span className="faint">{w.branch ?? (w.detached ? `detached at ${w.head.slice(0, 7)}` : '')}</span> {i === 0 && <span className="tag">Main folder</span>}
            </span>
            {i > 0 && (
              <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'worktree-remove', path: w.path })} aria-label={`Remove ${w.path}`}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {adding && (
        <PromptDialog
          title="Add a working folder"
          submit="Add"
          fields={[
            { name: 'path', label: 'New folder (a full path that does not exist yet)', placeholder: `${s.repo.path}-feature` },
            { name: 'branch', label: 'New branch name', placeholder: 'feature' },
          ]}
          onClose={() => setAdding(false)}
          onSubmit={(v) => (setAdding(false), void s.act({ type: 'worktree-add', path: v.path.trim(), branch: v.branch.trim(), create: true }))}
        />
      )}
    </>
  );
}

function Lfs() {
  const s = useSession();
  const info = useGitData((g, id) => g.lfs(id));
  const [adding, setAdding] = useState(false);
  if (info.data && !info.data.installed) return (<><Head title="Large files" /><Empty title="Git LFS is not installed">Git LFS keeps big files out of the repository's history. Install it from git-lfs.com, then come back.</Empty></>);
  return (
    <>
      <Head title="Large files">Git LFS keeps the patterns below out of the repository's history.</Head>
      <div className="toolbar toolbar--tight">
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          Track a pattern
        </button>
        <button type="button" className="btn" disabled={s.busy} onClick={() => void s.act({ type: 'lfs-pull' })}>
          Download the large files
        </button>
      </div>
      {info.data?.patterns.length === 0 && <p className="faint">No patterns tracked.</p>}
      <ul className="plain-list">
        {info.data?.patterns.map((p) => (
          <li key={p} className="plain-row">
            <span className="measured">{p}</span>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void s.act({ type: 'lfs-track', pattern: p, track: false })} aria-label={`Stop tracking ${p}`}>
              Stop tracking
            </button>
          </li>
        ))}
      </ul>
      {adding && (
        <PromptDialog title="Track a pattern with LFS" submit="Track" fields={[{ name: 'pattern', label: 'File pattern', placeholder: '*.psd' }]} onClose={() => setAdding(false)} onSubmit={(v) => (setAdding(false), void s.act({ type: 'lfs-track', pattern: v.pattern.trim(), track: true }))} />
      )}
    </>
  );
}

function Bisect() {
  const s = useSession();
  const [bad, setBad] = useState('HEAD');
  const [good, setGood] = useState('');
  const [said, setSaid] = useState('');
  const active = s.status?.inProgress === 'bisect';
  const mark = async (m: 'good' | 'bad' | 'skip') => {
    const done = await s.act({ type: 'bisect-mark', mark: m });
    const result = done.result as { message?: string } | undefined;
    if (result?.message) setSaid(result.message);
  };
  return (
    <>
      <Head title="Find a bug">Name a commit that works and one that does not. ZT Pilot checks out commits in between, and you say whether each is good or bad, until the first bad one is found.</Head>
      {!active ? (
        <form
          className="bisect-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const done = await s.act({ type: 'bisect-start', bad: bad.trim(), good: good.trim() });
            const result = done.result as { message?: string } | undefined;
            setSaid(result?.message ?? '');
          }}
        >
          <div className="field">
            <label htmlFor="bisect-bad">A commit with the bug</label>
            <input id="bisect-bad" value={bad} onChange={(e) => setBad(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="bisect-good">An older commit that worked</label>
            <input id="bisect-good" value={good} onChange={(e) => setGood(e.target.value)} placeholder="A branch, tag or commit" />
          </div>
          <button type="submit" className="btn btn--primary" disabled={s.busy || !bad.trim() || !good.trim()}>
            Start
          </button>
        </form>
      ) : (
        <div className="bisect-run">
          <p>Try the code at the commit that is checked out now, then say how it behaved.</p>
          <div className="commit-actions">
            <button type="button" className="btn" disabled={s.busy} onClick={() => void mark('good')}>
              This one is good
            </button>
            <button type="button" className="btn" disabled={s.busy} onClick={() => void mark('bad')}>
              This one is bad
            </button>
            <button type="button" className="btn btn--quiet" disabled={s.busy} onClick={() => void mark('skip')}>
              Skip it
            </button>
            <button type="button" className="btn btn--quiet btn--danger" disabled={s.busy} onClick={() => void s.act({ type: 'abort' })}>
              Stop searching
            </button>
          </div>
        </div>
      )}
      {said && <pre className="bisect-said">{said}</pre>}
    </>
  );
}

function GitSettings() {
  const s = useSession();
  const config = useGitData((g, id) => g.config(id));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [scope, setScope] = useState<'local' | 'global'>('global');
  const loaded = config.data;
  useEffect(() => {
    if (loaded) {
      setName(loaded['user.name']?.effective ?? '');
      setEmail(loaded['user.email']?.effective ?? '');
    }
  }, [loaded]);
  const save = async () => {
    const a = await s.act({ type: 'config', key: 'user.name', value: name.trim(), scope });
    if (a.ok) await s.act({ type: 'config', key: 'user.email', value: email.trim(), scope });
    config.reload();
  };
  return (
    <>
      <Head title="Settings">Who commits are made by. Git reads this the same way it does in a terminal.</Head>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="field">
          <label htmlFor="git-name">Name</label>
          <input id="git-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="git-email">Email</label>
          <input id="git-email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <fieldset className="choices">
          <legend className="visually-hidden">Where to save</legend>
          <label className="choice">
            <input type="radio" name="git-scope" checked={scope === 'global'} onChange={() => setScope('global')} />
            <span>For every repository on this machine</span>
          </label>
          <label className="choice">
            <input type="radio" name="git-scope" checked={scope === 'local'} onChange={() => setScope('local')} />
            <span>Only for this repository{loaded?.['user.name']?.local ? ' (one is set already)' : ''}</span>
          </label>
        </fieldset>
        <button type="submit" className="btn btn--primary" disabled={s.busy || !name.trim() || !email.trim()}>
          Save
        </button>
      </form>
    </>
  );
}
