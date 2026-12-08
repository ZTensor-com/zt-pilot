import { useEffect } from 'react';
import { formatDuration, formatMoment } from '../lib/format';
import { useGitData, useSession } from './session';

/** Every Git command the app ran for this repository, with what it printed. This is how a person checks what a button did. */
export function OperationLog({ onClose }: { onClose: () => void }) {
  const log = useGitData((g, id) => g.operations(id));
  const { refresh } = useSession();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const ops = [...(log.data ?? [])].reverse();
  return (
    <aside className="oplog" aria-label="Operation log">
      <header className="oplog-head">
        <h2>What ZT Pilot ran</h2>
        <button type="button" className="btn btn--quiet" onClick={() => void refresh()}>
          Reload
        </button>
        <button type="button" className="btn btn--quiet" onClick={onClose}>
          Close
        </button>
      </header>
      {ops.length === 0 && <p className="faint">Nothing yet. Each change you make is listed here with its command, so you can see what the buttons do.</p>}
      <ol className="oplog-list">
        {ops.map((op) => (
          <li key={op.id} className={op.ok ? 'op' : 'op op--failed'}>
            <div className="op-line">
              <code className="op-command">{op.command}</code>
            </div>
            <div className="op-meta faint">
              <span>{op.ok ? 'Done' : 'Failed'}</span>
              <span className="measured">{formatMoment(op.at)}</span>
              <span className="measured">{formatDuration(op.ms)}</span>
            </div>
            {(op.stdout.trim() || op.stderr.trim()) && <pre className="op-output">{[op.stdout.trim(), op.stderr.trim()].filter(Boolean).join('\n')}</pre>}
          </li>
        ))}
      </ol>
    </aside>
  );
}
