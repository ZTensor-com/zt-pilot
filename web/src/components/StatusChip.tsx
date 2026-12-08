import type { RunStatus } from '../../../shared/types';
import { STATUS_WORD } from '../lib/format';

/** A run's state, in words. The tint helps; the word is what carries it. */
export function StatusChip({ status }: { status: RunStatus }) {
  return <span className={`chip chip--${status}`}>{STATUS_WORD[status]}</span>;
}
