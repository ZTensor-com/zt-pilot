import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { firstFailure } from '../../../shared/failure';
import type { JobInfo, RunDetail } from '../../../shared/types';
import { messageOf } from '../api';
import { ErrorBlock, SkeletonRows } from '../components/States';
import { StatusChip } from '../components/StatusChip';
import { WhyFailed } from '../components/WhyFailed';
import { useApp } from '../context';
import { useNow } from '../hooks';
import { ACTIVE } from '../lib/derive';
import { formatDuration, formatMoment, PROVIDER_WORD, shortSha } from '../lib/format';

export function RunPage() {
  const { api } = useApp();
  const [params] = useSearchParams();
  const account = params.get('account') ?? '';
  const repo = params.get('repo') ?? '';
  const id = params.get('run') ?? '';
  const [run, setRun] = useState<RunDetail>();
  const [error, setError] = useState<string>();
  const active = run ? ACTIVE.includes(run.status) : false;
  const now = useNow(active ? 1_000 : null);

  const load = useCallback(async () => {
    try {
      setRun(await api.run(account, repo, id));
      setError(undefined);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [api, account, repo, id]);

  useEffect(() => {
    setRun(undefined);
    void load();
  }, [load]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load(), 6_000);
    return () => clearInterval(timer);
  }, [active, load]);

  if (error && !run) {
    return (
      <>
        <Back />
        <ErrorBlock message={error} onRetry={() => void load()}>
          The run may have been deleted, or the token may no longer see this repository.
        </ErrorBlock>
      </>
    );
  }
  if (!run) {
    return (
      <>
        <Back />
        <SkeletonRows rows={5} label="Loading the run" />
      </>
    );
  }

  const failure = run.status === 'failed' ? firstFailure(run.jobs) : null;
  const elapsed = run.durationMs ?? (run.startedAt ? now - Date.parse(run.startedAt) : null);
  return (
    <>
      <Back />
      <div className="run-head">
        <div className="run-title">
          <p className="run-where">
            <span>{run.repoName}</span>
            <span className="faint">{run.workflow}</span>
          </p>
          <h1>{run.title}</h1>
          <div className="run-status">
            <StatusChip status={run.status} />
            {run.attempt > 1 && <span className="tag tag--person">Attempt {run.attempt}</span>}
          </div>
        </div>
        <div className="run-open">
          <a className="btn" href={run.url} target="_blank" rel="noreferrer noopener">
            Open on {PROVIDER_WORD[run.provider]}
          </a>
        </div>
      </div>

      <dl className="panels facts">
        <Fact label="Branch" value={run.branch || 'none'} measured />
        <Fact label="Commit" value={shortSha(run.sha)} measured />
        <Fact label="Version" value={run.version ?? 'No version found'} measured={run.version !== null} />
        <Fact label="Started by" value={run.actor || 'unknown'} person />
        <Fact label="Triggered by" value={run.event.replaceAll('_', ' ') || 'unknown'} />
        <Fact label="Started" value={formatMoment(run.startedAt ?? run.createdAt)} measured />
        <Fact label={active ? 'Running for' : 'Took'} value={formatDuration(elapsed)} measured />
      </dl>

      {failure && (
        <section className="why-section" aria-labelledby="why-title">
          <h2 id="why-title">Why it failed</h2>
          <p>
            <WhyFailed failure={failure} />
          </p>
        </section>
      )}

      <section className="jobs-section" aria-labelledby="jobs-title">
        <h2 id="jobs-title">Jobs</h2>
        {run.jobs.length === 0 ? (
          <p className="faint">{ACTIVE.includes(run.status) ? 'No job has started yet.' : `${PROVIDER_WORD[run.provider]} lists no jobs for this run.`}</p>
        ) : (
          <Waterfall run={run} now={now} />
        )}
      </section>
    </>
  );
}

function Back() {
  return (
    <p className="back">
      <Link to="/activity">Activity</Link>
    </p>
  );
}

function Fact({ label, value, measured, person }: { label: string; value: string; measured?: boolean; person?: boolean }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd className={measured ? 'measured' : person ? 'person' : undefined}>{value}</dd>
    </div>
  );
}

const JOB_WORD: Partial<Record<JobInfo['status'], string>> = {
  queued: 'Not started',
  waiting: 'Waiting for approval',
  skipped: 'Skipped',
};

/** Jobs on one time axis: where each began, how long it ran, and what stopped what. */
function Waterfall({ run, now }: { run: RunDetail; now: number }) {
  const origin = Date.parse(run.startedAt ?? run.createdAt);
  const stamps = run.jobs.flatMap((j) => [j.startedAt && Date.parse(j.startedAt), j.completedAt && Date.parse(j.completedAt)]).filter((t): t is number => typeof t === 'number');
  const going = run.jobs.some((j) => j.status === 'running');
  const end = Math.max(origin + 1_000, ...stamps, going ? now : 0);
  const span = end - origin;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="waterfall">
      <div className="axis" aria-hidden="true">
        <span />
        <div className="axis-track">
          {ticks.map((t) => (
            <span key={t} className="measured axis-tick" style={{ left: `${t * 100}%` }}>
              {formatDuration(span * t)}
            </span>
          ))}
        </div>
        <span />
      </div>
      {run.jobs.map((job) => {
        const start = job.startedAt ? Date.parse(job.startedAt) : undefined;
        const stop = job.completedAt ? Date.parse(job.completedAt) : start !== undefined ? now : undefined;
        const left = start !== undefined ? ((start - origin) / span) * 100 : 0;
        const width = start !== undefined && stop !== undefined ? Math.max(0.6, ((stop - start) / span) * 100) : 0;
        const took = start !== undefined && stop !== undefined ? stop - start : null;
        return (
          <details key={job.id} className="job" open={job.status === 'failed'}>
            <summary className="job-row">
              <span className="job-name">
                <span className="job-title">{job.name}</span>
                {job.stage && <span className="faint job-stage">{job.stage}</span>}
              </span>
              <span className="job-track">
                {ticks.slice(1, -1).map((t) => (
                  <i key={t} className="grid-line" style={{ left: `${t * 100}%` }} />
                ))}
                {width > 0 ? (
                  <i className={`job-bar job-bar--${job.status}`} style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} />
                ) : (
                  <span className="job-note">{JOB_WORD[job.status] ?? ''}</span>
                )}
              </span>
              <span className="job-took">
                <StatusChip status={job.status} />
                <span className="measured">{formatDuration(took)}</span>
              </span>
            </summary>
            <div className="job-body">
              {job.steps.length === 0 ? (
                <p className="faint">
                  {PROVIDER_WORD[run.provider]} does not list the steps of a job.{' '}
                  {job.url && (
                    <a href={job.url} target="_blank" rel="noreferrer noopener">
                      Open the job
                    </a>
                  )}
                </p>
              ) : (
                <ol className="steps">
                  {job.steps.map((step, i) => (
                    <li key={`${step.name}-${i}`} className={`step step--${step.status}`}>
                      <span className="measured step-number">{i + 1}</span>
                      <span className="step-name">{step.name}</span>
                      <StatusChip status={step.status} />
                      <span className="measured step-took">{formatDuration(step.durationMs)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}
