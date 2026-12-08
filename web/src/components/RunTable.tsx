import { Link } from 'react-router-dom';
import type { RunSummary } from '../../../shared/types';
import { formatAgo, formatDuration, shortSha } from '../lib/format';
import { runPath, workflowPath } from '../lib/links';
import { StatusChip } from './StatusChip';

/** Every run, newest first. */
export function RunTable({ runs, now }: { runs: RunSummary[]; now: number }) {
  return (
    <table className="runs">
      <caption className="visually-hidden">Workflow runs, newest first</caption>
      <thead>
        <tr>
          <th scope="col">Status</th>
          <th scope="col">Run</th>
          <th scope="col" className="col-branch">
            Branch
          </th>
          <th scope="col" className="col-version">
            Version
          </th>
          <th scope="col" className="col-person">
            Started by
          </th>
          <th scope="col">Started</th>
          <th scope="col" className="num-col">
            Took
          </th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={`${run.accountId}\u0000${run.repoId}\u0000${run.id}`}>
            <td>
              <StatusChip status={run.status} />
              {run.attempt > 1 && <span className="tag tag--person runs-attempt">Attempt {run.attempt}</span>}
            </td>
            <th scope="row">
<div className="runs-name">
              <Link to={runPath(run)} className="runs-title">
                {run.title}
              </Link>
              <span className="runs-sub">
                <Link to={workflowPath(run)}>{run.workflow}</Link>
                <span className="runs-repo" title={run.repoName}>
                  {run.repoName}
                </span>
              </span>
            </div>
</th>
            <td className="col-branch">
              <span className="measured">{run.branch}</span>
              <span className="measured runs-sha">{shortSha(run.sha)}</span>
            </td>
            <td className="col-version" title={run.version ? `pom.xml at ${shortSha(run.sha)}` : 'No version found in pom.xml at this commit'}>
              {run.version ? <span className="measured">{run.version}</span> : <span className="faint">–</span>}
            </td>
            <td className="col-person">{run.actor ? <span className="person">{run.actor}</span> : <span className="faint">unknown</span>}</td>
            <td>
              <span className="measured" title={run.createdAt}>
                {formatAgo(run.createdAt, now)}
              </span>
            </td>
            <td className="num-col">
              <span className="measured">{formatDuration(run.durationMs)}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
