import type { ChecksState, ReviewState } from '../../../shared/types';

/** What the checks and the review of a pull request say, in words, with the chip colour that goes with each. */
export const CHECKS: Record<Exclude<ChecksState, 'none'>, { word: string; chip: string }> = {
  passing: { word: 'Passing', chip: 'success' },
  failing: { word: 'Failing', chip: 'failed' },
  pending: { word: 'Running', chip: 'running' },
};
export const REVIEW: Record<Exclude<ReviewState, 'none'>, { word: string; chip: string }> = {
  approved: { word: 'Approved', chip: 'success' },
  'changes-requested': { word: 'Changes requested', chip: 'failed' },
  'review-required': { word: 'Review needed', chip: 'waiting' },
};
