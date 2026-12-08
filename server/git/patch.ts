import type { DiffFile } from '../../shared/git';
import type { ParsedFile } from './parse';

/** The patch for whole hunks of one file, ready for `git apply`. */
export function hunkPatch(file: ParsedFile, hunkIndexes: readonly number[]): string {
  const chosen = hunkIndexes.map((i) => {
    const raw = file.hunksRaw[i];
    if (raw === undefined) throw new Error('That change is no longer there. Refresh and try again.');
    return raw;
  });
  return file.rawHeader + chosen.join('');
}

/**
 * The patch for chosen lines of one hunk. `selected` holds indexes into `hunk.lines`.
 *
 * `forward` (staging): an unchosen added line is left out, and an unchosen removed line stays as context.
 * `reverse` (unstaging from the index, or discarding from the working folder; the patch is applied with -R):
 * an unchosen added line stays as context, and an unchosen removed line is left out.
 * The header counts are recomputed here, and Git is also told to recount.
 */
export function linePatch(file: ParsedFile, hunkIndex: number, selected: ReadonlySet<number>, mode: 'forward' | 'reverse'): string {
  const hunk = file.hunks[hunkIndex];
  if (!hunk) throw new Error('That change is no longer there. Refresh and try again.');
  const body: string[] = [];
  let any = false;
  hunk.lines.forEach((line, i) => {
    const picked = selected.has(i);
    if (line.type === 'context') body.push(` ${line.text}`);
    else if (line.type === 'meta') body.push(`\\ ${line.text}`);
    else if (line.type === 'add') {
      if (picked) (body.push(`+${line.text}`), (any = true));
      else if (mode === 'reverse') body.push(` ${line.text}`);
    } else if (picked) (body.push(`-${line.text}`), (any = true));
    else if (mode === 'forward') body.push(` ${line.text}`);
  });
  if (!any) throw new Error('Choose at least one changed line.');
  // A "\ No newline" marker belongs to the line before it; drop one whose line was dropped.
  const cleaned = body.filter((row, i) => !(row.startsWith('\\') && (i === 0 || body[i - 1].startsWith('\\'))));
  const old = cleaned.filter((r) => r[0] === ' ' || r[0] === '-').length;
  const now = cleaned.filter((r) => r[0] === ' ' || r[0] === '+').length;
  return `${file.rawHeader}@@ -${hunk.oldStart},${old} +${hunk.newStart},${now} @@\n${cleaned.join('\n')}\n`;
}

export const summary = (files: DiffFile[]) => files.reduce((acc, f) => ({ additions: acc.additions + f.additions, deletions: acc.deletions + f.deletions }), { additions: 0, deletions: 0 });
