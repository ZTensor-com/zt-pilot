import { useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import type { GitInfo, LocalRepo } from '../../../shared/git';
import { messageOf } from '../api';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useApp } from '../context';
import { Dialog } from './Dialogs';
import { RepoView } from './RepoView';
import { SessionProvider } from './session';

const MIN_GIT = '2.25';

/** Whether this Git can do what ZT Pilot asks of it. An unreadable version is given the benefit of the doubt. */
export function gitUsable(version: string | null): boolean {
  if (!version) return false;
  const [major, minor] = version.split('.').map((n) => Number.parseInt(n, 10));
  if (Number.isNaN(major) || Number.isNaN(minor)) return true;
  return major > 2 || (major === 2 && minor >= 25);
}

/** The Code view: the repositories on this machine on the left, and the open one on the right. */
export function CodePage({ poll = true }: { poll?: boolean }) {
  const { api, state } = useApp();
  const navigate = useNavigate();
  const [repos, setRepos] = useState<LocalRepo[]>();
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [info, setInfo] = useState<GitInfo>();
  const git = state?.git;

  const load = useCallback(async () => {
    try {
      setInfo(await api.git.info());
      setRepos(await api.git.repos());
      setError(undefined);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [api]);
  useEffect(() => {
    if (git) void load();
  }, [git, load]);

  if (state && !git) return <Empty title="The Code view is part of the desktop app">Open ZT Pilot from the desktop app to work with the repositories on this machine. Everything here still works in the browser.</Empty>;
  if (info && !gitUsable(info.version))
    return (
      <Empty
        title={info.version ? 'Your Git is too old' : 'Git is not installed'}
        action={
          <a className="btn btn--primary" href="https://git-scm.com/downloads" target="_blank" rel="noreferrer">
            Get Git
          </a>
        }
      >
        {info.version ? `ZT Pilot needs Git ${MIN_GIT} or newer, and this Mac has ${info.version}.` : 'ZT Pilot runs the Git that is installed on this computer, and could not find one.'} Install it, then reopen ZT Pilot.
      </Empty>
    );
  if (error && !repos) return <ErrorBlock message={error} onRetry={() => void load()} />;
  if (!repos) return <SkeletonRows rows={4} label="Loading repositories" />;

  const added = async (repo: LocalRepo) => {
    setAdding(false);
    await load();
    navigate(`/code/${repo.id}/changes`);
  };

  return (
    <div className="code">
      <aside className="repo-rail" aria-label="Repositories">
        <div className="rail-head">
          <h2>Repositories</h2>
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Add
          </button>
        </div>
        {repos.length === 0 && <p className="faint rail-empty">None yet.</p>}
        <ul className="rail-list">
          {repos.map((r) => (
            <li key={r.id}>
              <NavLink to={`/code/${r.id}`} className="rail-item">
                <span className="rail-name">{r.name}</span>
                <span className="rail-sub faint">{r.missing ? 'Folder not found' : (r.link.fullName ?? (r.link.remote ? 'Remote not linked' : 'No remote'))}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </aside>
      <section className="code-main">
        <Routes>
          <Route
            index
            element={
              repos.length === 0 ? (
                <Empty
                  title="Work with your repositories here"
                  action={
                    <button type="button" className="btn btn--primary" onClick={() => setAdding(true)}>
                      Add a repository
                    </button>
                  }
                >
                  Open a folder you already have, clone one from GitHub or GitLab, or start a new one. Commit, push, pull, branch and everything else Git does is a button here, and each one shows the command it ran.
                </Empty>
              ) : (
                <Empty title="Choose a repository">Pick one on the left to see its changes and history.</Empty>
              )
            }
          />
          <Route path=":id/*" element={<RepoRoute repos={repos} reload={load} poll={poll} />} />
        </Routes>
      </section>
      {adding && <AddDialog onClose={() => setAdding(false)} onAdded={(r) => void added(r)} />}
    </div>
  );
}

function RepoRoute({ repos, reload, poll }: { repos: LocalRepo[]; reload: () => Promise<void>; poll: boolean }) {
  const { id } = useParams();
  const { api } = useApp();
  const navigate = useNavigate();
  const repo = repos.find((r) => r.id === id);
  const reloadRepos = useCallback(() => void reload(), [reload]);
  if (!repo) return <ErrorBlock message="That repository is not in the list." />;
  if (repo.missing)
    return (
      <Empty
        title={`${repo.name} was not found`}
        action={
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await api.git.removeRepo(repo.id);
              await reload();
              navigate('/code');
            }}
          >
            Remove it from the list
          </button>
        }
      >
        The folder {repo.path} is gone, moved, or no longer a repository. Nothing was deleted.
      </Empty>
    );
  return (
    <SessionProvider key={repo.id} repo={repo} api={api} poll={poll} reloadRepos={reloadRepos}>
      <RepoView />
      <RemoveRepo repo={repo} onRemoved={async () => { await reload(); navigate('/code'); }} />
    </SessionProvider>
  );
}

function RemoveRepo({ repo, onRemoved }: { repo: LocalRepo; onRemoved: () => Promise<void> }) {
  const { api } = useApp();
  const [sure, setSure] = useState(false);
  return (
    <div className="remove-repo">
      {sure ? (
        <span className="confirm">
          <span>Take {repo.name} off this list? The folder stays as it is.</span>
          <button type="button" className="btn btn--danger" onClick={() => void api.git.removeRepo(repo.id).then(onRemoved)}>
            Remove
          </button>
          <button type="button" className="btn btn--quiet" onClick={() => setSure(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" className="btn btn--quiet" onClick={() => setSure(true)}>
          Remove {repo.name} from the list
        </button>
      )}
    </div>
  );
}

function FolderField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  const pick = window.ztPilot?.pickFolder;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="inline-field">
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="/Users/you/projects/name" spellCheck={false} />
        {pick && (
          <button type="button" className="btn" onClick={async () => { const chosen = await pick(); if (chosen) onChange(chosen); }}>
            Choose a folder
          </button>
        )}
      </div>
    </div>
  );
}

function AddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (repo: LocalRepo) => void }) {
  const { api } = useApp();
  const [mode, setMode] = useState<'open' | 'clone' | 'new'>('open');
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [offerInit, setOfferInit] = useState(false);

  const run = async (job: () => Promise<LocalRepo>) => {
    setBusy(true);
    setError(undefined);
    setOfferInit(false);
    try {
      onAdded(await job());
    } catch (e) {
      const message = messageOf(e);
      setError(message);
      setOfferInit(mode === 'open' && /not a Git repository|not inside a Git/i.test(message));
    } finally {
      setBusy(false);
    }
  };
  const ready = mode === 'open' ? !!path.trim() : mode === 'clone' ? !!url.trim() && !!parent.trim() : !!path.trim();
  return (
    <Dialog title="Add a repository" onClose={onClose} wide>
      <div className="seg seg--block" role="group" aria-label="How to add">
        {([['open', 'Open a folder'], ['clone', 'Clone from an address'], ['new', 'Start a new repository']] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); setError(undefined); setOfferInit(false); }}>
            {label}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || busy) return;
          if (mode === 'open') void run(() => api.git.addRepo(path.trim()));
          else if (mode === 'clone') void run(() => api.git.clone({ url: url.trim(), parent: parent.trim(), ...(name.trim() ? { name: name.trim() } : {}) }));
          else void run(() => api.git.init({ path: path.trim(), branch: branch.trim() || 'main' }));
        }}
      >
        {mode === 'open' && <FolderField id="add-path" label="Folder" value={path} onChange={setPath} />}
        {mode === 'clone' && (
          <>
            <div className="field">
              <label htmlFor="add-url">Repository address</label>
              <input id="add-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/name.git" spellCheck={false} />
              <p className="field-help">If you are signed in to that site under Settings, Accounts, ZT Pilot signs in for you. Do not put a token in the address.</p>
            </div>
            <FolderField id="add-parent" label="Put it inside this folder" value={parent} onChange={setParent} />
            <div className="field">
              <label htmlFor="add-name">Folder name (optional)</label>
              <input id="add-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Taken from the address" />
            </div>
          </>
        )}
        {mode === 'new' && (
          <>
            <FolderField id="add-new" label="An existing folder to turn into a repository" value={path} onChange={setPath} />
            <div className="field">
              <label htmlFor="add-branch">First branch name</label>
              <input id="add-branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
            </div>
          </>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}{' '}
            {offerInit && (
              <button type="button" className="btn btn--quiet" onClick={() => { setMode('new'); setError(undefined); setOfferInit(false); }}>
                Start a repository in it instead
              </button>
            )}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn--quiet" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={!ready || busy} aria-busy={busy}>
            {busy ? 'Working' : mode === 'open' ? 'Add' : mode === 'clone' ? 'Clone' : 'Create'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
