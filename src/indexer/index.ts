/**
 * Codebase indexer
 *
 * Walks the workspace, honours .gitignore and size limits, extracts symbols with tree-sitter and caches the CodeIndex.
 */
export { describeWalk, walkWorkspace } from './fileWalker';
export type { WalkResult, WalkedFile } from './fileWalker';
export { fileExclusion, folderExclusion, isSecretFile, looksBinary } from './excludes';
export type { SkipReason } from './excludes';
export {
  SymbolExtractor,
  describeSymbols,
  extractSymbols,
  symbolLanguage,
} from './symbolExtractor';
export type { ExtractResult, FileSymbols } from './symbolExtractor';
export { MAX_SIGNATURE_LENGTH } from './typescriptSymbols';
