import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AccountInfo, Problem, RunStatus } from '../../../shared/types';
import { GithubSignIn } from '../components/GithubSignIn';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { Readings } from '../components/Readings';
import { RepoTable } from '../components/RepoTable';
import { RunTable } from '../components/RunTable';
import { WorkflowTable } from '../components/WorkflowTable';
import { useApp } from '../context';
import { setParam, useNow } from '../hooks';
import { ACTIVE, filterRuns, groupWorkflows, NO_VERSION, readings, repoRows } from '../lib/derive';
import { count, STATUS_WORD } from '../lib/format';
import { deleteView, MAX_VIEWS, queryOf, readViews, saveView } from '../lib/views';

const STATUSES: RunStatus[] = ['waiting', 'failed', 'running', 'queued', 'success', 'cancelled', 'skipped'];
const PAGE = 100;

export function Activity() {
  const { state, activity, activityError, activityLoading, refreshActivity } = useApp();
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState(PAGE);
  const search = useRef<HTMLInputElement>(null);

  const view = params.get('view') === 'runs' ? 'runs' : params.get('view') === 'repos' ? 'repos' : 'workflows';
  const status = STATUSES.find((s) => s === params.get('status'));
  const account = params.get('account') ?? undefined;
  const repo = params.get('repo') ?? undefined;
  const workflow = params.get('workflow') ?? undefined;
  const branch = params.get('branch') ?? undefined;
  const person = params.get('person') ?? undefined;
  const version = params.get('version') ?? undefined;
  const text = params.get('q') ?? '';
  const set = (name: string, value: string | undefined) => setParams(setParam(params, name, value), { replace: true });

  const runs = activity?.runs ?? [];
  const live = runs.some((r) => ACTIVE.includes(r.status));
  const now = useNow(live ? 1_000 : 30_000);
  const accounts = useMemo(() => new Map((state?.accounts ?? []).map((a) => [a.id, a] as [string, AccountInfo])), [state]);

  // Press / to search, the way every list tool does.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && target?.tagName !== 'INPUT' && target?.tagName !== 'TEXTAREA' && target?.tagName !== 'SELECT') {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => setShown(PAGE), [view, status, account, repo, workflow, branch, person, version, text]);

  const base = useMemo(() => filterRuns(runs, { account, repo, workflow, branch, actor: person, version, text }), [runs, account, repo, workflow, branch, person, version, text]);
  const allRows = useMemo(() => groupWorkflows(base), [base]);
  const rows = useMemo(() => (status ? allRows.filter((r) => r.latest.status === status) : allRows), [allRows, status]);
  const filteredRuns = useMemo(() => (status ? base.filter((r) => r.status === status) : base), [base, status]);
  const counts = useMemo(() => {
    const out = new Map<RunStatus, number>();
    if (view === 'workflows') for (const r of allRows) out.set(r.latest.status, (out.get(r.latest.status) ?? 0) + 1);
    else for (const r of base) out.set(r.status, (out.get(r.status) ?? 0) + 1);
    return out;
  }, [view, allRows, base]);

  const repoOptions = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; account: string }>();
    for (const r of runs) seen.set(`${r.accountId}\u0000${r.repoId}`, { id: r.repoId, name: r.repoName, account: r.accountId });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [runs]);

  // The choices for the three new filters come from every run, not the filtered ones, so a choice never vanishes once made.
  const choices = useMemo(() => {
    const unique = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => Boolean(v)))];
    return { branches: unique(runs.map((r) => r.branch)), people: unique(runs.map((r) => r.actor)), versions: unique(runs.map((r) => r.version)), hasUnversioned: runs.some((r) => r.version === null) };
  }, [runs]);

  const [views, setViews] = useState(readViews);
  const [naming, setNaming] = useState(false);
  const [viewName, setViewName] = useState('');
  const [viewError, setViewError] = useState<string>();
  const here = queryOf(params);
  const activeView = views.find((v) => v.query === here);
  const submitView = (event: FormEvent) => {
    event.preventDefault();
    if (!saveView(viewName, here)) {
      const full = views.length >= MAX_VIEWS && !views.some((v) => v.name.toLowerCase() === viewName.trim().toLowerCase());
      setViewError(!viewName.trim() ? 'Give the view a name.' : full ? `You can keep ${MAX_VIEWS} views. Delete one first.` : 'The view could not be saved on this device.');
      return;
    }
    setViews(readViews());
    setNaming(false);
    setViewName('');
    setViewError(undefined);
  };

  const filtered = Boolean(status || account || repo || workflow || branch || person || version || text);
  const repos = useMemo(() => (view === 'repos' ? repoRows(filteredRuns) : []), [view, filteredRuns]);
  const noAccounts = state !== undefined && state.accounts.length === 0;

  if (noAccounts) return <FirstRun />;

  const rowsOnScreen = view === 'workflows' ? rows.length : view === 'repos' ? repos.length : filteredRuns.length;

  return (
    <>
      <div className="page-head">
        <h1>Activity</h1>
        <p className="lead">
          {activity
            ? `${count(allRowsTotal(runs), 'workflow')} in ${count(activity.watched, 'repository', 'repositories')}, across ${count(state?.accounts.length ?? 0, 'account')}.`
            : 'Reading your workflows.'}
        </p>
      </div>

      {activity?.problems.map((p, i) => (
        <ProblemBanner key={i} problem={p} account={accounts.get(p.accountId)} />
      ))}
      {activityError && !activityLoading && (
        <p className="banner banner--bad" role="alert">
          {activityError} Showing what was loaded last.
        </p>
      )}

      {activity && activity.watched > 0 && <Readings data={readings(groupWorkflows(runs))} />}

      <div className="toolbar" role="search">
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === 'workflows'} onClick={() => set('view', undefined)}>
            Workflows
          </button>
          <button type="button" aria-pressed={view === 'runs'} onClick={() => set('view', 'runs')}>
            Runs
          </button>
          <button type="button" aria-pressed={view === 'repos'} onClick={() => set('view', 'repos')}>
            Repositories
          </button>
        </div>
        <div className="chips" role="group" aria-label="Show only">
          <button type="button" className="filter" aria-pressed={!status} onClick={() => set('status', undefined)}>
            All
          </button>
          {STATUSES.filter((s) => counts.get(s)).map((s) => (
            <button key={s} type="button" className="filter" aria-pressed={status === s} onClick={() => set('status', status === s ? undefined : s)}>
              {STATUS_WORD[s]} <span className="measured">{counts.get(s)}</span>
            </button>
          ))}
        </div>
        <div className="fields">
          {accounts.size > 1 && (
            <label className="field-inline">
              <span className="visually-hidden">Account</span>
              <select value={account ?? ''} onChange={(e) => set('account', e.target.value || undefined)}>
                <option value="">All accounts</option>
                {[...accounts.values()].map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.login}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field-inline">
            <span className="visually-hidden">Repository</span>
            <select value={repo ? `${account ?? ''}\u0000${repo}` : ''} onChange={(e) => {
              const [a, r] = e.target.value.split('\u0000');
              const next = setParam(setParam(params, 'repo', r || undefined), 'account', a || undefined);
              setParams(next, { replace: true });
            }}>
              <option value="">All repositories</option>
              {repoOptions.map((r) => (
                <option key={`${r.account}${r.id}`} value={`${r.account}\u0000${r.id}`}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span className="visually-hidden">Branch</span>
            <select value={branch ?? ''} onChange={(e) => set('branch', e.target.value || undefined)}>
              <option value="">All branches</option>
              {choices.branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span className="visually-hidden">Person</span>
            <select value={person ?? ''} onChange={(e) => set('person', e.target.value || undefined)}>
              <option value="">Everyone</option>
              {choices.people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span className="visually-hidden">Version</span>
            <select value={version ?? ''} onChange={(e) => set('version', e.target.value || undefined)}>
              <option value="">All versions</option>
              {choices.versions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
              {choices.hasUnversioned && <option value={NO_VERSION}>No version</option>}
            </select>
          </label>
          <label className="field-inline field-search">
            <span className="visually-hidden">Search runs</span>
            <input ref={search} type="search" name="q" value={text} placeholder="Search, or press /" autoComplete="off" onChange={(e) => set('q', e.target.value || undefined)} />
          </label>
          {(filtered || workflow) && (
            <button type="button" className="btn btn--quiet" onClick={() => setParams(setParam(new URLSearchParams(), 'view', view === 'workflows' ? undefined : view), { replace: true })}>
              Clear filters
            </button>
          )}
        </div>
        <div className="views" role="group" aria-label="Views">
          {views.length > 0 && (
            <label className="field-inline">
              <span className="visually-hidden">Saved views</span>
              <select
                value={activeView?.name ?? ''}
                onChange={(e) => {
                  const chosen = views.find((v) => v.name === e.target.value);
                  if (chosen) setParams(new URLSearchParams(chosen.query), { replace: true });
                }}
              >
                <option value="">Saved views</option>
                {views.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {activeView && (
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => {
                deleteView(activeView.name);
                setViews(readViews());
              }}
            >
              Delete view
            </button>
          )}
          {!activeView && here && !naming && (
            <button type="button" className="btn btn--quiet" onClick={() => setNaming(true)}>
              Save view
            </button>
          )}
          {naming && (
            <form className="view-name" onSubmit={submitView}>
              <input
                type="text"
                aria-label="View name"
                value={viewName}
                maxLength={40}
                autoFocus
                autoComplete="off"
                placeholder="Name this view"
                onChange={(e) => setViewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setNaming(false);
                    setViewError(undefined);
                  }
                }}
              />
              <button type="submit" className="btn btn--primary">
                Save
              </button>
              <button type="button" className="btn btn--quiet" onClick={() => { setNaming(false); setViewError(undefined); }}>
                Cancel
              </button>
              {viewError && <span role="alert" className="field-error">{viewError}</span>}
            </form>
          )}
        </div>
      </div>
      {workflow && (
        <p className="scope">
          Only the workflow <strong>{workflow}</strong>.
        </p>
      )}

      {!activity && activityLoading && <SkeletonRows rows={6} label="Loading workflows" />}
      {!activity && !activityLoading && activityError && <ErrorBlock message={activityError} onRetry={() => void refreshActivity(true)} />}
      {activity && activity.watched === 0 && (
        <Empty
          title="No repositories are being watched."
          action={
            <Link to="/settings/repositories" className="btn btn--primary">
              Choose repositories
            </Link>
          }
        >
          Pick the repositories whose workflows you want to follow, and they appear here.
        </Empty>
      )}
      {activity && activity.watched > 0 && rowsOnScreen === 0 && (
        <Empty
          title={filtered ? 'Nothing matches those filters.' : 'The watched repositories have no workflow runs yet.'}
          action={
            filtered && (
              <button type="button" className="btn" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                Clear filters
              </button>
            )
          }
        >
          {filtered ? 'Widen the filters to see more.' : 'Push a commit that triggers a workflow, or watch another repository.'}
        </Empty>
      )}
      {activity && rowsOnScreen > 0 && view === 'workflows' && <WorkflowTable rows={rows} accounts={accounts} now={now} />}
      {activity && rowsOnScreen > 0 && view === 'repos' && <RepoTable rows={repos} now={now} />}
      {activity && rowsOnScreen > 0 && view === 'runs' && (
        <>
          <RunTable runs={filteredRuns.slice(0, shown)} now={now} />
          {filteredRuns.length > shown && (
            <div className="more">
              <button type="button" className="btn" onClick={() => setShown((n) => n + PAGE)}>
                Show {Math.min(PAGE, filteredRuns.length - shown)} more
              </button>
              <span className="measured faint">
                {shown} of {filteredRuns.length}
              </span>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** A problem with an account or a repository, in words. A GitHub token that was refused can be replaced right here, by signing in again. */
function ProblemBanner({ problem: p, account }: { problem: Problem; account: AccountInfo | undefined }) {
  const { state, reloadState, refreshActivity } = useApp();
  const [other, setOther] = useState<string>();
  const canSignInAgain = p.code === 'unauthorized' && !p.repoName && account?.provider === 'github' && state?.oauth.github.configured;
  return (
    <div className="banner banner--bad" role="alert">
      <p>
        {p.repoName ? `${p.repoName}: ` : `${account?.login ?? 'An account'}: `}
        {p.message} <Link to="/settings/accounts">Check the accounts</Link>
      </p>
      {canSignInAgain && account && (
        <>
          <GithubSignIn
            again={{ login: account.login }}
            onAdded={async (signedIn) => {
              if (signedIn.login.toLowerCase() !== account.login.toLowerCase()) {
                setOther(signedIn.login);
                return;
              }
              setOther(undefined);
              await reloadState();
              await refreshActivity(true);
            }}
          />
          {other && (
            <p className="field-error">
              You signed in as {other}, not {account.login}. {account.login} still needs signing in: approve the code while signed in to GitHub as {account.login}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

const allRowsTotal = (runs: Parameters<typeof groupWorkflows>[0]) => groupWorkflows(runs).length;

function FirstRun() {
  return (
    <div className="first">
      <h1>See every workflow in one place.</h1>
      <p className="lead">Sign in to GitHub or GitLab, as many accounts as you use, and pick the repositories to follow.</p>
      <div className="first-actions">
        <Link to="/settings/accounts" className="btn btn--primary">
          Add an account
        </Link>
      </div>
      <p className="faint first-note">Your sign-ins stay on this machine, in a file only you can read.</p>
    </div>
  );
}
