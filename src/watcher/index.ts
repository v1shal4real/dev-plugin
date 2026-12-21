/**
 * File watcher
 *
 * Reacts to saves, renames, deletes and branch switches: incremental re-index, stale detection and progress evaluation.
 */
export { checkDrift, describeDrift, followTarget } from './drift';
export type { DriftResult, DriftServices, FollowedTarget } from './drift';
