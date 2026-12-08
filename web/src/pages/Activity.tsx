import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AccountInfo, RunStatus } from '../../../shared/types';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { Readings } from '../components/Readings';
import { RunTable } from '../components/RunTable';
import { WorkflowTable } from '../components/WorkflowTable';
import { useApp } from '../context';
import { setParam, useNow } from '../hooks';
import { ACTIVE, filterRuns, groupWorkflows, readings } from '../lib/derive';
import { count, STATUS_WORD } from '../lib/format';

const STATUSES: RunStatus[] = ['waiting', 'failed', 'running', 'queued', 'success', 'cancelled', 'skipped'];
const PAGE = 100;

export function Activity() {
  const { state, activity, activityError, activityLoading, refreshActivity } = useApp();
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState(PAGE);
  const search = useRef<HTMLInputElement>(null);

  const view = params.get('view') === 'runs' ? 'runs' : 'workflows';
  const status = STATUSES.find((s) => s === params.get('status'));
  const account = params.get('account') ?? undefined;
  const repo = params.get('repo') ?? undefined;
  const workflow = params.get('workflow') ?? undefined;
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

  useEffect(() => setShown(PAGE), [view, status, account, repo, workflow, text]);

  const base = useMemo(() => filterRuns(runs, { account, repo, workflow, text }), [runs, account, repo, workflow, text]);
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

  const filtered = Boolean(status || account || repo || workflow || text);
  const noAccounts = state !== undefined && state.accounts.length === 0;

  if (noAccounts) return <FirstRun />;

  const rowsOnScreen = view === 'workflows' ? rows.length : filteredRuns.length;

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
        <p key={i} className="banner banner--bad" role="alert">
          {p.repoName ? `${p.repoName}: ` : `${accounts.get(p.accountId)?.login ?? 'An account'}: `}
          {p.message} <Link to="/settings/accounts">Check the accounts</Link>
        </p>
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
          <label className="field-inline field-search">
            <span className="visually-hidden">Search runs</span>
            <input ref={search} type="search" name="q" value={text} placeholder="Search, or press /" autoComplete="off" onChange={(e) => set('q', e.target.value || undefined)} />
          </label>
          {(filtered || workflow) && (
            <button type="button" className="btn btn--quiet" onClick={() => setParams(setParam(new URLSearchParams(), 'view', view === 'runs' ? 'runs' : undefined), { replace: true })}>
              Clear filters
            </button>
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
