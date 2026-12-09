import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ChecksState, PullRequest, PullRequests, ReviewState } from '../../../shared/types';
import { messageOf } from '../api';
import { Empty, ErrorBlock, SkeletonRows } from '../components/States';
import { useApp } from '../context';
import { useNow } from '../hooks';
import { count, formatAgo, PROVIDER_WORD } from '../lib/format';

const CHECKS: Record<Exclude<ChecksState, 'none'>, { word: string; chip: string }> = {
  passing: { word: 'Passing', chip: 'success' },
  failing: { word: 'Failing', chip: 'failed' },
  pending: { word: 'Running', chip: 'running' },
};
const REVIEW: Record<Exclude<ReviewState, 'none'>, { word: string; chip: string }> = {
  approved: { word: 'Approved', chip: 'success' },
  'changes-requested': { word: 'Changes requested', chip: 'failed' },
  'review-required': { word: 'Review needed', chip: 'waiting' },
};
const POLL_MS = 60_000;

/** The open pull requests of the watched repositories, to read. Merging and reviewing stay on the provider's site, one click away. */
export function Pulls() {
  const { api, forcedRefreshes, scope } = useApp();
  const [data, setData] = useState<PullRequests>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const now = useNow(30_000);
  const pulls = useMemo(() => (data ? data.pulls.filter((p) => !scope || p.accountId === scope) : []), [data, scope]);
  const started = useRef(forcedRefreshes);

  const load = useCallback(
    async (fresh: boolean) => {
      setLoading(true);
      try {
        setData(await api.pulls(fresh));
        setError(undefined);
      } catch (e) {
        setError(messageOf(e));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );
  // Look again whenever the person presses Refresh, and now and then while the page is in view.
  useEffect(() => {
    void load(forcedRefreshes !== started.current);
  }, [load, forcedRefreshes]);
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) void load(false);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  return (
    <>
      <div className="page-head">
        <h1>Pull requests</h1>
        <p className="lead">{data ? (scope ? `${count(pulls.length, 'open pull request')}.` : `${count(data.pulls.length, 'open pull request')} in ${count(data.watched, 'repository', 'repositories')}.`) : 'Reading your pull requests.'}</p>
      </div>
      {data?.problems.map((p, i) => (
        <p key={i} className="banner banner--bad" role="alert">
          {p.repoName ? `${p.repoName}: ` : ''}
          {p.message} <Link to="/settings/accounts">Check the accounts</Link>
        </p>
      ))}
      {!data && loading && <SkeletonRows rows={5} label="Loading pull requests" />}
      {!data && !loading && error && <ErrorBlock message={error} onRetry={() => void load(true)} />}
      {data && data.watched === 0 && (
        <Empty
          title="No repositories are being watched."
          action={
            <Link to="/settings/repositories" className="btn btn--primary">
              Choose repositories
            </Link>
          }
        >
          Pick the repositories to follow, and their open pull requests appear here.
        </Empty>
      )}
      {data && data.watched > 0 && pulls.length === 0 && <Empty title="No open pull requests.">Nothing is waiting in the repositories you watch.</Empty>}
      {data && pulls.length > 0 && <PullTable pulls={pulls} now={now} />}
    </>
  );
}

function PullTable({ pulls, now }: { pulls: PullRequest[]; now: number }) {
  return (
    <table className="runs pulls">
      <caption className="visually-hidden">Open pull requests, most recently updated first</caption>
      <thead>
        <tr>
          <th scope="col">Pull request</th>
          <th scope="col">Branch</th>
          <th scope="col" className="col-person">
            Author
          </th>
          <th scope="col">Checks</th>
          <th scope="col">Review</th>
          <th scope="col">Updated</th>
        </tr>
      </thead>
      <tbody>
        {pulls.map((p) => (
          <tr key={`${p.accountId}\u0000${p.repoId}\u0000${p.id}`}>
            <th scope="row">
              <a href={p.url} target="_blank" rel="noreferrer" className="runs-title">
                {p.title}
              </a>{' '}
              {p.draft && <span className="tag">Draft</span>}
              <span className="runs-repo" title={`${PROVIDER_WORD[p.provider]}`}>
                {p.repoName} #{p.number}
              </span>
            </th>
            <td className="col-branch">
              <span className="measured">{p.branch}</span> <span className="faint">into</span> <span className="measured">{p.base}</span>
            </td>
            <td className="col-person">{p.author ? <span className="person">{p.author}</span> : <span className="faint">unknown</span>}</td>
            <td>{p.checks === 'none' ? <span className="faint">–</span> : <span className={`chip chip--${CHECKS[p.checks].chip}`}>{CHECKS[p.checks].word}</span>}</td>
            <td>{p.review === 'none' ? <span className="faint">–</span> : <span className={`chip chip--${REVIEW[p.review].chip}`}>{REVIEW[p.review].word}</span>}</td>
            <td>
              <span className="measured" title={p.updatedAt}>
                {formatAgo(p.updatedAt, now)}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
