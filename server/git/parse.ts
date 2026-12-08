import type { BlameLine, Branch, Commit, Diff, DiffFile, DiffHunk, DiffLine, FileState, GitStatus, RefLabel, ReflogEntry, Remote, Stash, StatusEntry, Submodule, Tag, Worktree } from '../../shared/git';

const STATE: Record<string, FileState> = { M: 'modified', T: 'typechange', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflicted' };
const state = (letter: string | undefined): FileState | null => (letter && letter !== '.' ? (STATE[letter] ?? 'modified') : null);

export type ParsedStatus = Omit<GitStatus, 'inProgress' | 'step' | 'hasCommits'>;

/** `git status --porcelain=v2 --branch -z --untracked-files=all` */
export function parseStatus(output: string, limit = 5000): ParsedStatus {
  const out: ParsedStatus = { branch: null, detached: false, head: null, upstream: null, ahead: 0, behind: 0, entries: [], truncated: false };
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (token.startsWith('# ')) {
      const [key, ...rest] = token.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') out.head = value === '(initial)' ? null : value;
      else if (key === 'branch.head') {
        out.detached = value === '(detached)';
        out.branch = out.detached ? null : value;
      } else if (key === 'branch.upstream') out.upstream = value;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) [out.ahead, out.behind] = [Number(m[1]), Number(m[2])];
      }
      continue;
    }
    let entry: StatusEntry | undefined;
    const kind = token[0];
    if (kind === '1' || kind === '2') {
      const fields = token.split(' ');
      const xy = fields[1];
      const head = kind === '1' ? 8 : 9;
      const filePath = fields.slice(head).join(' ');
      entry = { path: filePath, index: state(xy[0]), worktree: state(xy[1]), conflict: false, submodule: fields[2]?.startsWith('S') ?? false };
      if (kind === '2') entry.origPath = tokens[++i];
    } else if (kind === 'u') {
      const fields = token.split(' ');
      entry = { path: fields.slice(10).join(' '), index: 'conflicted', worktree: 'conflicted', conflict: true, conflictKind: fields[1], submodule: fields[2]?.startsWith('S') ?? false };
    } else if (kind === '?') {
      entry = { path: token.slice(2), index: null, worktree: 'untracked', conflict: false, submodule: false };
    }
    if (!entry) continue;
    if (out.entries.length >= limit) out.truncated = true;
    else out.entries.push(entry);
  }
  return out;
}

export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s%x1e';

export function parseDecorations(text: string, remotes: readonly string[]): RefLabel[] {
  if (!text.trim()) return [];
  const labels: RefLabel[] = [];
  for (const raw of text.split(', ')) {
    const item = raw.trim();
    if (!item) continue;
    if (item === 'HEAD') labels.push({ name: 'HEAD', type: 'head' });
    else if (item.startsWith('HEAD -> ')) labels.push({ name: item.slice(8), type: 'branch', current: true });
    else if (item.startsWith('tag: ')) labels.push({ name: item.slice(5), type: 'tag' });
    else if (remotes.some((r) => item.startsWith(`${r}/`))) labels.push({ name: item, type: 'remote' });
    else labels.push({ name: item, type: 'branch' });
  }
  return labels;
}

export function parseLog(output: string, remotes: readonly string[] = []): Commit[] {
  return output
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.trim())
    .map((record) => {
      const [sha, parents, author, email, date, refs, subject] = record.split('\x1f');
      return { sha, short: sha.slice(0, 7), parents: parents ? parents.split(' ') : [], author, email, date, subject: subject ?? '', refs: parseDecorations(refs ?? '', remotes) };
    });
}

const unquote = (value: string): string => {
  if (!(value.startsWith('"') && value.endsWith('"'))) return value;
  const bytes: number[] = [];
  const inner = value.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== '\\') {
      bytes.push(...Buffer.from(inner[i]));
      continue;
    }
    const next = inner[++i];
    if (/[0-7]/.test(next)) {
      const octal = inner.slice(i, i + 3);
      bytes.push(parseInt(octal, 8));
      i += octal.length - 1;
    } else bytes.push({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 }[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
};

export interface ParsedFile extends DiffFile {
  /** The lines from "diff --git" up to the first hunk, so a hunk can be applied on its own. */
  rawHeader: string;
  hunksRaw: string[];
}

/** A unified diff of one or more files. `maxBytes` cuts it short. */
export function parseDiffRaw(text: string): ParsedFile[] {
  const files: ParsedFile[] = [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let file: ParsedFile | undefined;
  let header: string[] = [];
  let hunk: { parsed: DiffHunk; raw: string[] } | undefined;
  let renameFrom: string | undefined;
  let renameTo: string | undefined;
  let minus: string | undefined;
  let plus: string | undefined;

  const closeHunk = () => {
    if (file && hunk) {
      file.hunks.push(hunk.parsed);
      file.hunksRaw.push(hunk.raw.join('\n') + '\n');
    }
    hunk = undefined;
  };
  const closeFile = () => {
    closeHunk();
    if (!file) return;
    file.rawHeader = header.join('\n') + '\n';
    const named = (p: string | undefined) => (p && p !== '/dev/null' ? unquote(p).replace(/^[ab]\//, '') : undefined);
    const from = renameFrom ? unquote(renameFrom) : named(minus);
    const to = renameTo ? unquote(renameTo) : named(plus);
    if (file.status === 'renamed') {
      file.path = to ?? file.path;
      file.oldPath = from;
    } else file.path = to ?? from ?? file.path;
    files.push(file);
    file = undefined;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      closeFile();
      const rest = line.slice(11);
      // "a/P b/P" when the file keeps its name; a rename line corrects it afterwards.
      const half = (rest.length - 5) / 2;
      const guess = Number.isInteger(half) && rest.startsWith('a/') && rest.slice(half + 3, half + 5) === 'b/' ? unquote(rest.slice(2, 2 + half)) : unquote(rest.split(' b/').pop() ?? rest);
      file = { path: guess, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [], rawHeader: '', hunksRaw: [] };
      header = [line];
      renameFrom = renameTo = minus = plus = undefined;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('@@')) {
        const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        hunk = { parsed: { header: line, oldStart: Number(m?.[1] ?? 0), oldLines: m?.[2] === undefined ? 1 : Number(m[2]), newStart: Number(m?.[3] ?? 0), newLines: m?.[4] === undefined ? 1 : Number(m[4]), lines: [] }, raw: [line] };
        continue;
      }
      header.push(line);
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) [file.status, renameFrom] = ['renamed', line.slice(12)];
      else if (line.startsWith('rename to ')) renameTo = line.slice(10);
      else if (line.startsWith('--- ')) minus = line.slice(4).replace(/\t$/, '');
      else if (line.startsWith('+++ ')) plus = line.slice(4).replace(/\t$/, '');
      else if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) file.binary = true;
      continue;
    }
    if (line.startsWith('@@')) {
      closeHunk();
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      hunk = { parsed: { header: line, oldStart: Number(m?.[1] ?? 0), oldLines: m?.[2] === undefined ? 1 : Number(m[2]), newStart: Number(m?.[3] ?? 0), newLines: m?.[4] === undefined ? 1 : Number(m[4]), lines: [] }, raw: [line] };
      continue;
    }
    hunk.raw.push(line);
    const mark = line[0];
    const body: DiffLine = mark === '+' ? { type: 'add', text: line.slice(1) } : mark === '-' ? { type: 'del', text: line.slice(1) } : mark === '\\' ? { type: 'meta', text: line.slice(2) } : { type: 'context', text: line.slice(1) };
    hunk.parsed.lines.push(body);
    if (body.type === 'add') file.additions++;
    else if (body.type === 'del') file.deletions++;
  }
  closeFile();
  return files;
}

export function parseDiff(text: string, truncated = false): Diff {
  const files: DiffFile[] = parseDiffRaw(text).map(({ rawHeader: _h, hunksRaw: _r, ...file }) => file);
  return { files, truncated };
}

export function parseBranches(output: string): Branch[] {
  const branches: Branch[] = [];
  for (const line of output.split('\n')) {
    if (!line) continue;
    const [ref, sha, upstream, track, head, subject, date] = line.split('\x1f');
    const remote = ref.startsWith('refs/remotes/');
    const name = ref.replace(/^refs\/(heads|remotes)\//, '');
    if (remote && name.endsWith('/HEAD')) continue;
    const ahead = /ahead (\d+)/.exec(track ?? '');
    const behind = /behind (\d+)/.exec(track ?? '');
    branches.push({ name, sha, upstream: upstream || null, ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: (track ?? '').includes('gone'), current: head === '*', remote, subject: subject ?? '', date: date ?? '' });
  }
  return branches;
}

export function parseTags(output: string): Tag[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, sha, type, target, subject] = line.split('\x1f');
      return { name, sha: type === 'tag' && target ? target : sha, annotated: type === 'tag', subject: subject ?? '' };
    });
}

export function parseStashes(output: string): Stash[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, sha, message, date] = line.split('\x1f');
      return { index: Number(/\{(\d+)\}/.exec(ref)?.[1] ?? 0), ref, sha, message, date };
    });
}

export function parseRemotes(output: string): Remote[] {
  const remotes = new Map<string, Remote>();
  for (const line of output.split('\n')) {
    const m = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const remote = remotes.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
    if (m[3] === 'fetch') remote.fetchUrl = m[2];
    else remote.pushUrl = m[2];
    remotes.set(m[1], remote);
  }
  return [...remotes.values()];
}

export function parseReflog(output: string): ReflogEntry[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, selector, message, date] = line.split('\x1f');
      return { sha, selector, message, date };
    });
}

/** `git blame --line-porcelain` */
export function parseBlame(output: string): BlameLine[] {
  const lines: BlameLine[] = [];
  let current: Partial<BlameLine> & { line?: number } = {};
  for (const row of output.split('\n')) {
    const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(row);
    if (header) current = { sha: header[1], line: Number(header[2]) };
    else if (row.startsWith('author ')) current.author = row.slice(7);
    else if (row.startsWith('author-time ')) current.date = new Date(Number(row.slice(12)) * 1000).toISOString();
    else if (row.startsWith('\t')) {
      lines.push({ line: current.line ?? lines.length + 1, sha: current.sha ?? '', author: current.author ?? '', date: current.date ?? '', text: row.slice(1) });
      current = {};
    }
  }
  return lines;
}

export function parseSubmodules(output: string): Submodule[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const mark = line[0];
      const m = /^[ +\-U]([0-9a-f]+) (\S+)(?: \((.*)\))?/.exec(line);
      return { path: m?.[2] ?? '', sha: m?.[1] ?? '', describe: m?.[3] ?? '', state: mark === '-' ? 'uninitialized' : mark === '+' ? 'modified' : mark === 'U' ? 'conflict' : 'ok' } as Submodule;
    });
}

export function parseWorktrees(output: string): Worktree[] {
  const trees: Worktree[] = [];
  for (const block of output.split('\n\n')) {
    if (!block.trim()) continue;
    const tree: Worktree = { path: '', head: '', branch: null, bare: false, detached: false, locked: false };
    for (const row of block.split('\n')) {
      if (row.startsWith('worktree ')) tree.path = row.slice(9);
      else if (row.startsWith('HEAD ')) tree.head = row.slice(5);
      else if (row.startsWith('branch ')) tree.branch = row.slice(7).replace(/^refs\/heads\//, '');
      else if (row === 'bare') tree.bare = true;
      else if (row === 'detached') tree.detached = true;
      else if (row.startsWith('locked')) tree.locked = true;
    }
    trees.push(tree);
  }
  return trees;
}
