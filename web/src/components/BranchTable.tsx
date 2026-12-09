import { Link } from 'react-router-dom';
import type { BranchInfo } from '../../../shared/types';
import { count, formatAgo } from '../lib/format';
import { runPath } from '../lib/links';
import { CHECKS, REVIEW } from '../lib/words';
import { StatusChip } from './StatusChip';

const dash = <span className="faint">–</span>;

/** Every branch of one repository: what it is at, its newest run, its last commit, its open pull request, and how far it is from the default branch. */
export function BranchTable({ accountId, repoId, repoName, branches, now }: { accountId: string; repoId: string; repoName: string; branches: BranchInfo[]; now: number }) {
  return (
    <table className="runs branches">
      <caption className="visually-hidden">Branches of {repoName}</caption>
      <thead>
        <tr>
          <th scope="col">Branch</th>
          <th scope="col" className="col-version">
            Version
          </th>
          <th scope="col">Newest run</th>
          <th scope="col">Last commit</th>
          <th scope="col">Pull request</th>
          <th scope="col">Against default</th>
        </tr>
      </thead>
      <tbody>
        {branches.map((b) => (
          <tr key={b.name}>
            <th scope="row">
              <div className="repo-name">
                <span className="measured branch-name" title={b.name}>
                  {b.name}
                </span>
                {b.isDefault && <span className="tag">Default</span>}
                {b.protected && <span className="tag">Protected</span>}
              </div>
            </th>
            <td className="col-version" title={b.version ? `Version at ${b.sha.slice(0, 7)}` : `No version found at ${b.sha.slice(0, 7)}`}>
              {b.version ? <span className="measured">{b.version}</span> : dash}
            </td>
            <td>
              {b.run ? (
                <Link to={runPath({ accountId, repoId, id: b.run.id })} className="branch-run" title={`${b.run.workflow}, ${formatAgo(b.run.createdAt, now)}`}>
                  <StatusChip status={b.run.status} /> <span className="clip">{b.run.workflow}</span>
                </Link>
              ) : (
                dash
              )}
            </td>
            <td>
              {b.subject || b.author || b.committedAt ? (
                <span className="branch-commit">
                  {b.subject && (
                    <span className="clip" title={b.subject}>
                      {b.subject}
                    </span>
                  )}
                  <span className="faint">{[b.author, b.committedAt ? formatAgo(b.committedAt, now) : null].filter(Boolean).join(' · ')}</span>
                </span>
              ) : (
                dash
              )}
            </td>
            <td>
              {b.pull ? (
                <span className="branch-pull">
                  <a href={b.pull.url} target="_blank" rel="noreferrer noopener" className="clip">
                    #{b.pull.number} {b.pull.title}
                  </a>
                  <span className="branch-pull-state">
                    {b.pull.draft && <span className="tag">Draft</span>}
                    {b.pull.checks !== 'none' && <span className={`chip chip--${CHECKS[b.pull.checks].chip}`}>{CHECKS[b.pull.checks].word}</span>}
                    {b.pull.review !== 'none' && <span className={`chip chip--${REVIEW[b.pull.review].chip}`}>{REVIEW[b.pull.review].word}</span>}
                  </span>
                </span>
              ) : (
                dash
              )}
            </td>
            <td>
              {b.ahead === null || b.behind === null ? (
                dash
              ) : (
                <span className="measured" role="img" aria-label={`${count(b.ahead, 'commit')} ahead, ${b.behind} behind the default branch`}>
                  +{b.ahead} −{b.behind}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
