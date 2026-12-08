import { useState } from 'react';
import type { Diff, DiffFile, DiffHunk } from '../../../shared/git';
import { count } from '../lib/format';

export type DiffMode = 'unstaged' | 'staged' | 'readonly';
export type PartialTarget = 'stage' | 'unstage' | 'discard';

const LINE_CAP = 1500;
const WORD = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed' } as const;
const MARK = { add: '+', del: '−', context: ' ', meta: '\\' } as const;

interface Props {
  diff: Diff;
  mode: DiffMode;
  /** Stage, unstage or discard one hunk, or chosen lines of it. */
  onPartial?: (file: DiffFile, hunk: number, target: PartialTarget, lines?: number[]) => void;
  busy?: boolean;
}

/** A unified diff, file by file. In the changes view each hunk can be taken whole, and single lines can be ticked and taken. */
export function DiffView({ diff, mode, onPartial, busy }: Props) {
  if (diff.files.length === 0) return <p className="faint diff-empty">No changes to show.</p>;
  return (
    <div className="diff">
      {diff.files.map((file) => (
        <FileDiff key={file.path} file={file} mode={mode} onPartial={onPartial} busy={busy} />
      ))}
      {diff.truncated && <p className="faint diff-note">This diff is very large, so only the start of it is shown.</p>}
    </div>
  );
}

function FileDiff({ file, mode, onPartial, busy }: { file: DiffFile } & Omit<Props, 'diff'>) {
  const total = file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const [all, setAll] = useState(false);
  let budget = all ? Infinity : LINE_CAP;
  return (
    <section className="diff-file" aria-label={file.path}>
      <header className="diff-head">
        <span className="diff-path measured">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
        <span className="tag">{WORD[file.status]}</span>
        {!file.binary && (
          <span className="measured diff-counts">
            <span className="diff-plus">+{file.additions}</span> <span className="diff-minus">−{file.deletions}</span>
          </span>
        )}
      </header>
      {file.binary && <p className="faint diff-note">This is a binary file, so there is nothing to compare line by line.</p>}
      {file.hunks.map((hunk, index) => {
        const shown = Math.max(0, Math.min(hunk.lines.length, budget));
        budget -= shown;
        return <Hunk key={index} file={file} hunk={hunk} index={index} visible={shown} mode={mode} onPartial={onPartial} busy={busy} />;
      })}
      {!all && total > LINE_CAP && (
        <button type="button" className="btn btn--quiet diff-more" onClick={() => setAll(true)}>
          Show the other {count(total - LINE_CAP, 'line')}
        </button>
      )}
    </section>
  );
}

function Hunk({ file, hunk, index, visible, mode, onPartial, busy }: { file: DiffFile; hunk: DiffHunk; index: number; visible: number } & Omit<Props, 'diff'>) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  if (visible === 0 && hunk.lines.length > 0) return null;
  const editable = mode !== 'readonly' && !!onPartial;
  const toggle = (i: number) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  const rows = hunk.lines.slice(0, visible).map((line, i) => {
    const row = { line, i, old: line.type === 'add' || line.type === 'meta' ? '' : String(oldNo), now: line.type === 'del' || line.type === 'meta' ? '' : String(newNo) };
    if (line.type !== 'add' && line.type !== 'meta') oldNo++;
    if (line.type !== 'del' && line.type !== 'meta') newNo++;
    return row;
  });
  const chosen = [...picked].sort((a, b) => a - b);
  const apply = (target: PartialTarget, lines?: number[]) => {
    onPartial?.(file, index, target, lines);
    setPicked(new Set());
  };
  const takeWord = mode === 'staged' ? 'Unstage' : 'Stage';
  const takeTarget: PartialTarget = mode === 'staged' ? 'unstage' : 'stage';
  return (
    <div className="hunk">
      <div className="hunk-head">
        <code className="hunk-title">{hunk.header}</code>
        {editable && (
          <span className="hunk-actions">
            {chosen.length > 0 ? (
              <>
                <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => apply(takeTarget, chosen)}>
                  {takeWord} {count(chosen.length, 'line')}
                </button>
                {mode === 'unstaged' && (
                  <button type="button" className="btn btn--quiet btn--danger" disabled={busy} onClick={() => apply('discard', chosen)}>
                    Discard {count(chosen.length, 'line')}
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => apply(takeTarget)}>
                  {takeWord} hunk
                </button>
                {mode === 'unstaged' && (
                  <button type="button" className="btn btn--quiet btn--danger" disabled={busy} onClick={() => apply('discard')}>
                    Discard hunk
                  </button>
                )}
              </>
            )}
          </span>
        )}
      </div>
      <div className="hunk-lines" role="table" aria-label={`Changes in ${file.path}`}>
        {rows.map(({ line, i, old, now }) => (
          <div key={i} role="row" className={`dl dl--${line.type}${picked.has(i) ? ' dl--picked' : ''}`}>
            <span className="dl-pick" role="cell">
              {editable && (line.type === 'add' || line.type === 'del') && <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} aria-label={`Select ${line.type === 'add' ? 'added' : 'removed'} line ${now || old}`} />}
            </span>
            <span className="dl-no measured" role="cell">
              {old}
            </span>
            <span className="dl-no measured" role="cell">
              {now}
            </span>
            <span className="dl-mark" role="cell" aria-label={line.type === 'add' ? 'added' : line.type === 'del' ? 'removed' : undefined}>
              {MARK[line.type]}
            </span>
            <code className="dl-text" role="cell">
              {line.text || ' '}
            </code>
          </div>
        ))}
      </div>
    </div>
  );
}
