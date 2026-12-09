import { Link } from 'react-router-dom';
import type { RepoRow } from '../lib/derive';
import { count, formatAgo, PROVIDER_WORD } from '../lib/format';
import { runPath } from '../lib/links';
import { StatusChip } from './StatusChip';

/** The repositories side by side: the version each one's default branch is on, and its latest run there. */
export function RepoTable({ rows, now }: { rows: RepoRow[]; now: number }) {
  return (
    <table className="runs repos">
      <caption className="visually-hidden">Repositories, by name</caption>
      <thead>
        <tr>
          <th scope="col">Repository</th>
          <th scope="col" className="col-version">
            Version
          </th>
          <th scope="col">Latest run</th>
          <th scope="col">Workflows</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">
              <span className="runs-repo" title={row.repoName}>
                {row.repoName}
              </span>{' '}
              <span className="tag">{PROVIDER_WORD[row.provider]}</span>
            </th>
            <td className="col-version" title={row.version ? `Version on ${row.defaultBranch}` : `No version found on ${row.defaultBranch}`}>
              {row.version ? <span className="measured">{row.version}</span> : <span className="faint">–</span>}
            </td>
            <td>
              {row.latest ? (
                <span className="ledger-line">
                  <StatusChip status={row.latest.status} />
                  <Link to={runPath(row.latest)} className="measured ledger-ago" title={row.latest.title}>
                    {formatAgo(row.latest.createdAt, now)}
                  </Link>
                  <span className="measured faint">{row.defaultBranch}</span>
                </span>
              ) : (
                <span className="faint">No run on {row.defaultBranch}</span>
              )}
            </td>
            <td>
              <span className="measured">{count(row.workflows, 'workflow')}</span>
              {row.failing > 0 && <span className="tag tag--bad">{row.failing} failing</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
