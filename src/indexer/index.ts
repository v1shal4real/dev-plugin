/**
 * Codebase indexer
 *
 * Walks the workspace, honours .gitignore and size limits, extracts symbols with tree-sitter and caches the CodeIndex.
 */
export { describeWalk, walkWorkspace } from './fileWalker';
export type { WalkResult, WalkedFile } from './fileWalker';
export { fileExclusion, folderExclusion, isSecretFile, looksBinary } from './excludes';
export type { SkipReason } from './excludes';
