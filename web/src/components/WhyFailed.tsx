import type { Failure } from '../../../shared/types';

/** Where a run failed, in a line: the job and step, and a link to read the log on the provider's site. */
export function WhyFailed({ failure }: { failure: Failure }) {
  return (
    <span className="why">
      <span className="faint">Failed in</span> <span className="measured">{failure.step ? `${failure.job} › ${failure.step}` : failure.job}</span>
      {failure.url && (
        <>
          {' '}
          <a href={failure.url} target="_blank" rel="noreferrer">
            Open the log
          </a>
        </>
      )}
    </span>
  );
}
