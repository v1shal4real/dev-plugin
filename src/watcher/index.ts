/**
 * File watcher
 *
 * Reacts to saves, renames, deletes and branch switches: incremental re-index, stale detection and progress evaluation.
 */
export { checkDrift, describeDrift, followMappedPlaces, followTarget } from './drift';
export type { DriftResult, DriftServices, FollowedTarget } from './drift';
export { CodeWatcher, WATCH_DELAY_MS, reindexChanged } from './fileWatcher';
export type { WatcherServices } from './fileWatcher';
