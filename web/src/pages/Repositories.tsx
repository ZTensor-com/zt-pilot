import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AccountInfo, RepoInfo } from '../../../shared/types';
import { messageOf } from '../api';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useApp } from '../context';
import { setParam, useNow } from '../hooks';
import { count, formatAgo, PROVIDER_WORD } from '../lib/format';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; repos: RepoInfo[] };

export function Repositories() {
  const { api, state, reloadState, refreshActivity } = useApp();
  const [params, setParams] = useSearchParams();
  const [loads, setLoads] = useState<Record<string, Load>>({});
  const [failure, setFailure] = useState<string>();
  const now = useNow(60_000);
  const accounts = state?.accounts ?? [];

  const text = params.get('q') ?? '';
  const account = params.get('account') ?? '';
  const onlyWatched = params.get('show') === 'watched';
  const withArchived = params.get('archived') === '1';
  const set = (name: string, value: string | undefined) => setParams(setParam(params, name, value), { replace: true });

  const load = useCallback(
    async (a: AccountInfo, refresh = false) => {
      setLoads((l) => ({ ...l, [a.id]: { status: 'loading' } }));
      try {
        const repos = await api.repos(a.id, refresh);
        setLoads((l) => ({ ...l, [a.id]: { status: 'ready', repos } }));
      } catch (e) {
        setLoads((l) => ({ ...l, [a.id]: { status: 'error', message: messageOf(e) } }));
      }
    },
    [api],
  );

  const key = accounts.map((a) => a.id).join(',');
  useEffect(() => {
    for (const a of accounts) void load(a);
    // Reload only when the set of accounts changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, load]);

  const all = useMemo(() => Object.values(loads).flatMap((l) => (l.status === 'ready' ? l.repos : [])), [loads]);
  const visible = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return all
      .filter((r) => (!account || r.accountId === account) && (withArchived || !r.archived) && (!onlyWatched || r.watched) && (!needle || r.fullName.toLowerCase().includes(needle) || (r.description ?? '').toLowerCase().includes(needle)))
      .sort((a, b) => Number(b.watched) - Number(a.watched) || Date.parse(b.pushedAt ?? '') - Date.parse(a.pushedAt ?? '') || a.fullName.localeCompare(b.fullName));
  }, [all, text, account, onlyWatched, withArchived]);

  const watchedCount = all.filter((r) => r.watched).length;
  const loading = accounts.some((a) => !loads[a.id] || loads[a.id].status === 'loading');
  const selectAll = useRef<HTMLInputElement>(null);
  const visibleWatched = visible.filter((r) => r.watched).length;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = visibleWatched > 0 && visibleWatched < visible.length;
  }, [visibleWatched, visible.length]);

  /** Change what is watched at once on screen, then tell the server, and undo the change if it cannot keep it. */
  const watch = async (repos: RepoInfo[], watched: boolean) => {
    const changing = repos.filter((r) => r.watched !== watched);
    if (changing.length === 0) return;
    setFailure(undefined);
    const mark = (value: boolean, which: RepoInfo[]) =>
      setLoads((l) => {
        const next = { ...l };
        for (const [id, entry] of Object.entries(l)) {
          if (entry.status !== 'ready') continue;
          next[id] = { status: 'ready', repos: entry.repos.map((r) => (which.some((c) => c.accountId === r.accountId && c.id === r.id) ? { ...r, watched: value } : r)) };
        }
        return next;
      });
    mark(watched, changing);
    try {
      const byAccount = new Map<string, string[]>();
      for (const r of changing) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r.id]);
      for (const [id, ids] of byAccount) await api.setWatched(id, ids, watched);
      await reloadState();
      void refreshActivity(true);
    } catch (e) {
      mark(!watched, changing);
      setFailure(messageOf(e));
    }
  };

  if (state && accounts.length === 0) {
    return (
      <>
        <div className="section-head">
          <h2>Repositories</h2>
        </div>
        <Empty title="There is no account to read repositories from." action={<Link to="/settings/accounts" className="btn btn--primary">Add an account</Link>}>
          Add a GitHub or GitLab account first; its repositories are listed here.
        </Empty>
      </>
    );
  }

  return (
    <>
      <div className="section-head">
        <h2>Repositories</h2>
        <p className="lead">
          {loading && all.length === 0 ? 'Reading your repositories.' : `Watching ${watchedCount} of ${count(all.length, 'repository', 'repositories')}. Their workflows show on Activity.`}
        </p>
      </div>

      {failure && (
        <p className="banner banner--bad" role="alert">
          {failure}
        </p>
      )}

      <div className="toolbar" role="search">
        <div className="seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={!onlyWatched} onClick={() => set('show', undefined)}>
            All
          </button>
          <button type="button" aria-pressed={onlyWatched} onClick={() => set('show', 'watched')}>
            Watched
          </button>
        </div>
        <div className="fields">
          {accounts.length > 1 && (
            <label className="field-inline">
              <span className="visually-hidden">Account</span>
              <select value={account} onChange={(e) => set('account', e.target.value || undefined)}>
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.login}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field-inline field-search">
            <span className="visually-hidden">Search repositories</span>
            <input type="search" name="q" value={text} placeholder="Search repositories" autoComplete="off" onChange={(e) => set('q', e.target.value || undefined)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={withArchived} onChange={(e) => set('archived', e.target.checked ? '1' : undefined)} />
            <span>Include archived</span>
          </label>
        </div>
      </div>

      {accounts.map((a) => {
        const entry = loads[a.id];
        return entry?.status === 'error' ? (
          <ErrorBlock key={a.id} message={`Could not read the repositories of ${a.login}.`} onRetry={() => void load(a, true)}>
            {entry.message}
          </ErrorBlock>
        ) : null;
      })}

      {loading && all.length === 0 && <SkeletonRows rows={8} label="Loading repositories" />}
      {!loading && visible.length === 0 && (
        <Empty
          title={all.length === 0 ? 'These accounts show no repositories.' : 'No repository matches.'}
          action={
            all.length > 0 && (
              <button type="button" className="btn" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                Clear filters
              </button>
            )
          }
        >
          {all.length === 0 ? 'The token may only reach repositories it was not given. Check its permissions under Accounts.' : 'Try fewer words, or include archived repositories.'}
        </Empty>
      )}

      {visible.length > 0 && (
        <table className="repos">
          <caption className="visually-hidden">Repositories, with a switch for each to watch its workflows</caption>
          <thead>
            <tr>
              <th scope="col" className="col-watch">
                <label className="watch">
                  <input ref={selectAll} type="checkbox" aria-label={`Watch all ${visible.length} shown`} checked={visible.length > 0 && visibleWatched === visible.length} onChange={(e) => void watch(visible, e.target.checked)} />
                </label>
              </th>
              <th scope="col">Repository</th>
              <th scope="col" className="col-about">
                About
              </th>
              <th scope="col" className="col-branch">
                Default branch
              </th>
              <th scope="col">Last push</th>
              {accounts.length > 1 && (
                <th scope="col" className="col-person">
                  Account
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={`${r.accountId}\u0000${r.id}`} className={r.watched ? 'row--watched' : undefined}>
                <td className="col-watch">
                  <label className="watch">
                    <input type="checkbox" aria-label={`Watch ${r.fullName}`} checked={r.watched} onChange={(e) => void watch([r], e.target.checked)} />
                  </label>
                </td>
                <th scope="row">
<div className="repo-name">
                  <a href={r.url} target="_blank" rel="noreferrer noopener" title="Open on the provider">
                    {r.fullName}
                  </a>
                  {r.private && <span className="tag">Private</span>}
                  {r.archived && <span className="tag">Archived</span>}
                </div>
</th>
                <td className="col-about faint" title={r.description ?? undefined}>
                  <span className="clip">{r.description ?? ''}</span>
                </td>
                <td className="col-branch">
                  <span className="measured">{r.defaultBranch}</span>
                </td>
                <td>
                  <span className="measured">{formatAgo(r.pushedAt, now)}</span>
                </td>
                {accounts.length > 1 && (
                  <td className="col-person">
                    <span className="account-cell">
                      {accounts.find((a) => a.id === r.accountId)?.login}
                      <span className="faint">{PROVIDER_WORD[accounts.find((a) => a.id === r.accountId)?.provider ?? 'github']}</span>
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
