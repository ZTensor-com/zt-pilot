import { Link } from 'react-router-dom';
import type { Readings as ReadingsData, WorkflowRow } from '../lib/derive';
import { workflowPath } from '../lib/links';

const MOST = 3;

function Names({ rows, empty }: { rows: WorkflowRow[]; empty: string }) {
  if (rows.length === 0) return <p className="reading-none">{empty}</p>;
  return (
    <ul className="reading-list">
      {rows.slice(0, MOST).map((row) => (
        <li key={row.key}>
          <Link to={workflowPath(row)}>{row.workflow}</Link>
          <span className="reading-repo">{row.repoName}</span>
        </li>
      ))}
      {rows.length > MOST && <li className="reading-more">and {rows.length - MOST} more</li>}
    </ul>
  );
}

/** Three readings, cut from one surface: who is wanted, what is broken, what is moving. Each is a count of the workflows on screen. */
export function Readings({ data }: { data: ReadingsData }) {
  return (
    <section aria-label="What needs a look" className="panels readings">
      <div className="reading reading--waiting">
        <h2 className="reading-label">Waiting for a person</h2>
        <p className="reading-figure measured" data-zero={data.waiting.length === 0}>{data.waiting.length}</p>
        <Names rows={data.waiting} empty="Nothing is waiting for approval." />
      </div>
      <div className="reading reading--failing">
        <h2 className="reading-label">Failing on the default branch</h2>
        <p className="reading-figure measured" data-zero={data.failing.length === 0}>{data.failing.length}</p>
        <Names rows={data.failing} empty="Every default branch last passed." />
      </div>
      <div className="reading reading--running">
        <h2 className="reading-label">Running now</h2>
        <p className="reading-figure measured" data-zero={data.running.length === 0}>{data.running.length}</p>
        <Names rows={data.running} empty="Nothing is running." />
      </div>
    </section>
  );
}
