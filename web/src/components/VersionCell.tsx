import type { RunSummary } from '../../../shared/types';
import { isSnapshotOnDefault } from '../lib/derive';
import { shortSha } from '../lib/format';

/** The version of the repository a run was for, with a mark when it changed since the run before, and a quiet label for a SNAPSHOT on the default branch. */
export function VersionCell({ run, changedFrom, latest = false }: { run: RunSummary; changedFrom?: string; latest?: boolean }) {
  const where = latest ? `${shortSha(run.sha)}, the latest run` : shortSha(run.sha);
  return (
    <td className="col-version" title={run.version ? `Version at ${where}` : `No version found at ${where}`}>
      {run.version ? <span className="measured">{run.version}</span> : <span className="faint">–</span>}
      {changedFrom && <span className="vchange" role="img" aria-label={`Changed from ${changedFrom}`} title={`Changed from ${changedFrom}`} />}
      {isSnapshotOnDefault(run) && (
        <span className="vsnapshot" title="A SNAPSHOT version on the default branch: this build is not a release.">
          snapshot
        </span>
      )}
    </td>
  );
}
