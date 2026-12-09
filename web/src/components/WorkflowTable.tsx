import { Link } from 'react-router-dom';
import type { AccountInfo } from '../../../shared/types';
import { runKey, versionChanges, type WorkflowRow } from '../lib/derive';
import { formatAgo, formatDuration, PROVIDER_WORD } from '../lib/format';
import { runPath, workflowPath } from '../lib/links';
import { RunStrip } from './RunStrip';
import { StatusChip } from './StatusChip';
import { VersionCell } from './VersionCell';
import { WhyFailed } from './WhyFailed';

/** The ledger: one row per workflow, with how its recent runs went drawn beside it. */
export function WorkflowTable({ rows, accounts, now }: { rows: WorkflowRow[]; accounts: Map<string, AccountInfo>; now: number }) {
  const several = accounts.size > 1;
  return (
    <table className="ledger">
      <caption className="visually-hidden">Workflows and how their last runs went</caption>
      <thead>
        <tr>
          <th scope="col">Workflow</th>
          <th scope="col">Last runs, oldest to newest</th>
          <th scope="col">Latest run</th>
          <th scope="col" className="col-version">
            Version
          </th>
          <th scope="col" className="num-col">
            Usual time
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const { latest } = row;
          const account = accounts.get(row.accountId);
          return (
            <tr key={row.key} className={row.latest.status === 'waiting' ? 'row--wanted' : row.failingStreak > 0 ? 'row--failing' : undefined}>
              <th scope="row">
<div className="ledger-name">
                <Link to={workflowPath(row)} className="ledger-workflow">
                  {row.workflow}
                </Link>
                <span className="ledger-repo" title={row.repoName}>
                  {row.repoName}
                </span>
                <span className="ledger-tags">
                  <span className="tag">{PROVIDER_WORD[row.provider]}</span>
                  {several && account && <span className="tag">{account.login}</span>}
                  {row.failingStreak > 1 && <span className="tag tag--bad">Failed {row.failingStreak} times running</span>}
                  {row.flaky ? (
                    <span className="tag tag--bad" title="Passes only after being run again, so a single failure here is probably noise.">
                      Flaky: {row.flake.retried} of {row.flake.finished} needed a retry
                    </span>
                  ) : (
                    row.retriedToPass && <span className="tag tag--person">Passed on a retry</span>
                  )}
                </span>
              </div>
</th>
              <td>
                <RunStrip runs={row.runs} now={now} />
              </td>
              <td className="ledger-latest">
                <span className="ledger-line">
                  <StatusChip status={latest.status} />
                  <Link to={runPath(latest)} className="measured ledger-ago" title={latest.title}>
                    {formatAgo(latest.createdAt, now)}
                  </Link>
                </span>
                <span className="ledger-meta">
                  <span className="measured">{latest.branch}</span>
                  {latest.actor && <span className="person">{latest.actor}</span>}
                </span>
                {latest.status === 'failed' && latest.failure && <WhyFailed failure={latest.failure} />}
              </td>
              <VersionCell run={latest} latest changedFrom={versionChanges(row.runs).get(runKey(latest))} />
              <td className="num-col">
                <span className="measured">{formatDuration(row.medianMs)}</span>
                {row.drift !== null && (
                  <span className={`drift ${row.drift > 0 ? 'drift--slower' : 'drift--faster'}`}>
                    {Math.round(Math.abs(row.drift) * 100)}% {row.drift > 0 ? 'slower' : 'faster'} lately
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
