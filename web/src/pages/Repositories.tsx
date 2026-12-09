import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AccountInfo, RepoBranches, RepoInfo } from '../../../shared/types';
import { messageOf } from '../api';
import { BranchTable } from '../components/BranchTable';
import { Icon } from '../components/Icon';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { StatusChip } from '../components/StatusChip';
import { useApp } from '../context';
import { setParam, useNow } from '../hooks';
import { count, formatAgo, PROVIDER_WORD } from '../lib/format';
import { runPath } from '../lib/links';

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

/** At most this many repositories ask for their default branch at the same time. */
const QUICK_AT_ONCE = 4;

const keyOf = (accountId: string, repoId: string) => `${accountId}:${repoId}`;

/** The repositories being watched, each a row that opens to all of its branches. */
export function Repositories() {
  const { api, state, scope, forcedRefreshes } = useApp();
  const [params, setParams] = useSearchParams();
  const now = useNow(60_000);
  const [repoLoads, setRepoLoads] = useState<Record<string, Load<RepoInfo[]>>>({});
  const [quick, setQuick] = useState<Record<string, Load<RepoBranches>>>({});
  const [full, setFull] = useState<Record<string, Load<RepoBranches>>>({});
  const requested = useRef(new Set<string>());
  const reposSeen = useRef(forcedRefreshes);
  const quickSeen = useRef(forcedRefreshes);

  const accounts = useMemo(() => (state?.accounts ?? []).filter((a) => !scope || a.id === scope), [state, scope]);
  const text = params.get('q') ?? '';
  const openKeys = params.getAll('open');
  const open = useMemo(() => new Set(openKeys), [openKeys.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRepos = useCallback(
    async (a: AccountInfo, fresh: boolean) => {
      setRepoLoads((l) => ({ ...l, [a.id]: { status: 'loading' } }));
      try {
        const data = await api.repos(a.id, fresh);
        setRepoLoads((l) => ({ ...l, [a.id]: { status: 'ready', data } }));
      } catch (e) {
        setRepoLoads((l) => ({ ...l, [a.id]: { status: 'error', message: messageOf(e) } }));
      }
    },
    [api],
  );

  const accountsKey = accounts.map((a) => a.id).join(',');
  useEffect(() => {
    const fresh = forcedRefreshes !== reposSeen.current;
    reposSeen.current = forcedRefreshes;
    for (const a of accounts) void loadRepos(a, fresh);
    // Read again when the set of accounts changes, or when the person presses Refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountsKey, loadRepos, forcedRefreshes]);

  const watched = useMemo(
    () =>
      accounts
        .flatMap((a) => {
          const load = repoLoads[a.id];
          return load?.status === 'ready' ? load.data.filter((r) => r.watched) : [];
        })
        .sort((a, b) => Date.parse(b.pushedAt ?? '') - Date.parse(a.pushedAt ?? '') || a.fullName.localeCompare(b.fullName)),
    [accounts, repoLoads],
  );
  const watchedKey = watched.map((r) => keyOf(r.accountId, r.id)).join('\n');

  const loadQuick = useCallback(
    async (r: RepoInfo, fresh: boolean) => {
      const k = keyOf(r.accountId, r.id);
      setQuick((l) => ({ ...l, [k]: { status: 'loading' } }));
      try {
        const data = fresh ? await api.branches(r.accountId, r.id, { refresh: true }) : await api.branches(r.accountId, r.id);
        setQuick((l) => ({ ...l, [k]: { status: 'ready', data } }));
      } catch (e) {
        setQuick((l) => ({ ...l, [k]: { status: 'error', message: messageOf(e) } }));
      }
    },
    [api],
  );
  const loadFull = useCallback(
    async (r: RepoInfo, fresh: boolean) => {
      const k = keyOf(r.accountId, r.id);
      requested.current.add(k);
      setFull((l) => ({ ...l, [k]: { status: 'loading' } }));
      try {
        const data = await api.branches(r.accountId, r.id, fresh ? { all: true, refresh: true } : { all: true });
        setFull((l) => ({ ...l, [k]: { status: 'ready', data } }));
      } catch (e) {
        setFull((l) => ({ ...l, [k]: { status: 'error', message: messageOf(e) } }));
      }
    },
    [api],
  );

  // Each repository's default branch, a few at a time.
  useEffect(() => {
    let cancelled = false;
    const fresh = forcedRefreshes !== quickSeen.current;
    quickSeen.current = forcedRefreshes;
    const queue = [...watched];
    const worker = async () => {
      for (let r = queue.shift(); r && !cancelled; r = queue.shift()) await loadQuick(r, fresh);
    };
    void Promise.all(Array.from({ length: Math.min(QUICK_AT_ONCE, queue.length) }, worker));
    return () => {
      cancelled = true;
    };
    // Ask again only when the repositories on the page change, or when the person presses Refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedKey, loadQuick, forcedRefreshes]);

  // Every branch of each repository that is open, once.
  const lastRefresh = useRef(forcedRefreshes);
  useEffect(() => {
    const fresh = forcedRefreshes !== lastRefresh.current;
    if (fresh) {
      lastRefresh.current = forcedRefreshes;
      requested.current.clear();
    }
    for (const r of watched) {
      const k = keyOf(r.accountId, r.id);
      if (open.has(k) && !requested.current.has(k)) void loadFull(r, fresh);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, watchedKey, loadFull, forcedRefreshes]);

  const setOpen = (keys: string[]) => {
    const next = setParam(params, 'open', undefined);
    for (const k of keys) next.append('open', k);
    setParams(next, { replace: true });
  };
  const toggle = (k: string) => setOpen(open.has(k) ? openKeys.filter((x) => x !== k) : [...openKeys, k]);

  const needle = text.trim().toLowerCase();
  const matches = (r: RepoInfo) => {
    if (!needle) return true;
    if (r.fullName.toLowerCase().includes(needle)) return true;
    const k = keyOf(r.accountId, r.id);
    const loaded = (full[k]?.status === 'ready' ? full[k] : quick[k]) as Load<RepoBranches> | undefined;
    return loaded?.status === 'ready' && loaded.data.branches.some((b) => b.name.toLowerCase().includes(needle));
  };
  const visible = watched.filter(matches);
  const allOpen = visible.length > 0 && visible.every((r) => open.has(keyOf(r.accountId, r.id)));
  const loading = !state || accounts.some((a) => repoLoads[a.id]?.status !== 'ready' && repoLoads[a.id]?.status !== 'error');
  const someUnopened = watched.some((r) => full[keyOf(r.accountId, r.id)]?.status !== 'ready');

  if (state && accounts.length === 0) {
    return (
      <>
        <div className="page-head">
          <h1>Repositories</h1>
        </div>
        <Empty title="There is no account to read repositories from." action={<Link to="/settings/accounts" className="btn btn--primary">Add an account</Link>}>
          Add a GitHub or GitLab account first; the repositories you watch are listed here.
        </Empty>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>Repositories</h1>
        <p className="lead">{loading && watched.length === 0 ? 'Reading your repositories.' : needle ? `${visible.length} of ${count(watched.length, 'watched repository', 'watched repositories')}.` : `${count(watched.length, 'watched repository', 'watched repositories')}. Open one to see all its branches.`}</p>
      </div>

      {accounts.map((a) => {
        const load = repoLoads[a.id];
        return load?.status === 'error' ? (
          <ErrorBlock key={a.id} message={`Could not read the repositories of ${a.login}.`} onRetry={() => void loadRepos(a, true)}>
            {load.message}
          </ErrorBlock>
        ) : null;
      })}

      {watched.length > 0 && (
        <div className="toolbar" role="search">
          <button
            type="button"
            className="btn"
            onClick={() => setOpen(allOpen ? [] : visible.map((r) => keyOf(r.accountId, r.id)))}
          >
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
          <div className="fields">
            <label className="field-inline field-search">
              <span className="visually-hidden">Search repositories and branches</span>
              <input type="search" name="q" value={text} placeholder="Search repositories and branches" autoComplete="off" onChange={(e) => setParams(setParam(params, 'q', e.target.value || undefined), { replace: true })} />
            </label>
          </div>
        </div>
      )}
      {needle && someUnopened && <p className="faint">Branches are searched in the repositories that are open.</p>}

      {loading && watched.length === 0 && <SkeletonRows rows={6} label="Loading repositories" />}
      {!loading && accounts.length > 0 && watched.length === 0 && accounts.every((a) => repoLoads[a.id]?.status === 'ready') && (
        <Empty title="No repository is watched yet." action={<Link to="/settings/repositories" className="btn btn--primary">Choose repositories</Link>}>
          Pick the repositories to follow and they are listed here, with all their branches.
        </Empty>
      )}
      {watched.length > 0 && visible.length === 0 && (
        <Empty
          title="No repository or branch matches."
          action={
            <button type="button" className="btn" onClick={() => setParams(setParam(params, 'q', undefined), { replace: true })}>
              Clear search
            </button>
          }
        >
          Try fewer words, or open a repository to search its branches.
        </Empty>
      )}

      {visible.length > 0 && (
        <ul className="repo-list">
          <li className="repo-line repo-line--head" aria-hidden="true">
            <span>Repository</span>
            <span>Default branch</span>
            <span>Version</span>
            <span>Newest run</span>
            <span>Last push</span>
          </li>
          {visible.map((r) => {
            const k = keyOf(r.accountId, r.id);
            return (
              <RepoRow
                key={k}
                repo={r}
                account={accounts.find((a) => a.id === r.accountId)}
                showAccount={accounts.length > 1}
                quick={quick[k]}
                full={full[k]}
                open={open.has(k)}
                needle={needle}
                now={now}
                onToggle={() => toggle(k)}
                onRetryQuick={() => void loadQuick(r, true)}
                onRetryFull={() => void loadFull(r, true)}
              />
            );
          })}
        </ul>
      )}
    </>
  );
}

function RepoRow({ repo, account, showAccount, quick, full, open, needle, now, onToggle, onRetryQuick, onRetryFull }: { repo: RepoInfo; account: AccountInfo | undefined; showAccount: boolean; quick: Load<RepoBranches> | undefined; full: Load<RepoBranches> | undefined; open: boolean; needle: string; now: number; onToggle: () => void; onRetryQuick: () => void; onRetryFull: () => void }) {
  const id = `branches-${repo.accountId}-${repo.id}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const main = quick?.status === 'ready' ? (quick.data.branches.find((b) => b.isDefault) ?? null) : null;
  const waiting = !quick || quick.status === 'loading';
  const nameMatches = !needle || repo.fullName.toLowerCase().includes(needle);
  return (
    <li className="repo-item">
      <div className="repo-line">
        <span className="repo-title">
          <button type="button" className="repo-toggle" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
            <Icon name="chevron" size={16} className="chevron" />
            <span className="clip">{repo.fullName}</span>
          </button>
          {repo.private && <span className="tag">Private</span>}
          <a href={repo.url} target="_blank" rel="noreferrer noopener" className="repo-ext" aria-label={`Open ${repo.fullName} on ${PROVIDER_WORD[account?.provider ?? 'github']}`} title="Open on the provider">
            ↗
          </a>
          {showAccount && account && <span className="faint repo-account">{account.login}</span>}
        </span>
        <span className="measured" title="Default branch">
          {repo.defaultBranch}
        </span>
        <span title="Version on the default branch">{waiting ? <span className="faint">…</span> : main?.version ? <span className="measured">{main.version}</span> : <span className="faint">–</span>}</span>
        <span title="Newest run on the default branch">
          {waiting ? (
            <span className="faint">…</span>
          ) : main?.run ? (
            <Link to={runPath({ accountId: repo.accountId, repoId: repo.id, id: main.run.id })}>
              <StatusChip status={main.run.status} />
            </Link>
          ) : (
            <span className="faint">–</span>
          )}
        </span>
        <span className="measured" title="Last push">
          {formatAgo(repo.pushedAt, now)}
        </span>
      </div>
      {quick?.status === 'error' && (
        <ErrorBlock message={`Could not read ${repo.fullName}.`} onRetry={onRetryQuick}>
          {quick.message}
        </ErrorBlock>
      )}
      {open && (
        <div id={id} className="repo-branches">
          {(!full || full.status === 'loading') && <SkeletonRows rows={3} label={`Loading branches of ${repo.fullName}`} />}
          {full?.status === 'error' && (
            <ErrorBlock message={`Could not read the branches of ${repo.fullName}.`} onRetry={onRetryFull}>
              {full.message}
            </ErrorBlock>
          )}
          {full?.status === 'ready' && (
            <>
              <BranchTable accountId={repo.accountId} repoId={repo.id} repoName={repo.fullName} branches={nameMatches ? full.data.branches : full.data.branches.filter((b) => b.name.toLowerCase().includes(needle))} now={now} />
              {full.data.truncated && <p className="faint">Showing the newest 100 branches.</p>}
            </>
          )}
        </div>
      )}
    </li>
  );
}
