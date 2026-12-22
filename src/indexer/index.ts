/**
 * Codebase indexer
 *
 * Walks the workspace, honours .gitignore and size limits, extracts symbols with tree-sitter and caches the CodeIndex.
 */
export { countLines, describeWalk, hashContent, walkPaths, walkWorkspace } from './fileWalker';
export type { PathsResult, WalkResult, WalkedFile } from './fileWalker';
export { fileExclusion, folderExclusion, isSecretFile, looksBinary } from './excludes';
export type { SkipReason } from './excludes';
export {
  SymbolExtractor,
  describeSymbols,
  extractSymbols,
  symbolLanguage,
} from './symbolExtractor';
export type { ExtractOptions, ExtractResult, FileSymbols, SymbolSource } from './symbolExtractor';
export {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  mayHaveDocumentSymbols,
  readDocumentSymbols,
  toCodeSymbols,
} from './documentSymbols';
export { MAX_SIGNATURE_LENGTH } from './symbolHelpers';
export {
  DEFAULT_GIT_CONTEXT,
  MAX_COMMIT_MESSAGE_LENGTH,
  attachGitContext,
  describeGitContext,
  parseGitLog,
  readGitContext,
} from './gitContext';
export type { GitContext, GitContextOptions } from './gitContext';
export { INDEX_FILE_NAME, INDEX_FORMAT, IndexCache } from './indexCache';
export { buildIndex, describeCacheUse, updateIndex } from './buildIndex';
export type { BuildIndexOptions, BuildIndexResult, UpdateIndexResult } from './buildIndex';
