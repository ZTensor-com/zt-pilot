import { Link } from 'react-router-dom';
import type { RunSummary } from '../../../shared/types';
import { stripBars } from '../lib/derive';
import { count, formatAgo, formatDuration, STATUS_WORD } from '../lib/format';
import { runPath } from '../lib/links';

const SUMMARY_ORDER = ['success', 'failed', 'running', 'waiting', 'queued', 'cancelled', 'skipped'] as const;

/**
 * The last runs of one workflow, oldest to newest. A bar is as tall as the run took; a failed run wears a cap,
 * so the colour is never the only sign. A pointer can open any bar; the keyboard reaches the runs through the table.
 */
export function RunStrip({ runs, now, limit = 24 }: { runs: RunSummary[]; now: number; limit?: number }) {
  const bars = stripBars(runs, limit, now);
  const counts = new Map<string, number>();
  for (const { run } of bars) counts.set(run.status, (counts.get(run.status) ?? 0) + 1);
  const summary = SUMMARY_ORDER.filter((s) => counts.has(s))
    .map((s) => `${counts.get(s)} ${STATUS_WORD[s].toLowerCase()}`)
    .join(', ');
  return (
    <div className="strip" role="img" aria-label={`Last ${count(bars.length, 'run')}: ${summary}`}>
      {bars.map(({ run, height }) => (
        <Link
          key={run.id}
          to={runPath(run)}
          tabIndex={-1}
          className={`bar bar--${run.status}`}
          style={{ height: `${Math.round(height * 100)}%` }}
          title={`${STATUS_WORD[run.status]}, ${run.title}. ${run.branch}, ${formatDuration(run.durationMs)}, ${formatAgo(run.createdAt, now)}`}
        />
      ))}
    </div>
  );
}
