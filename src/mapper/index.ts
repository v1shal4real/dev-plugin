/**
 * AI mapping engine
 *
 * Shortlists likely files locally, builds the mapping prompt, batches tasks, calls the LLM and validates returned paths and lines against the index.
 */
export { codeExcerpt, isPrivateFile, readSources, uriForIndexedPath } from './codeSources';
export type { CodeExcerpt, ExcerptLimits } from './codeSources';
export { DEFAULT_MAPPING_PROMPT, buildMappingPrompt, estimateTokens } from './prompt';
export type {
  BatchItem,
  MappingPrompt,
  MappingPromptOptions,
  PromptTask,
  TrimStep,
} from './prompt';
export { DEFAULT_SHORTLIST, Shortlister, shortlistFiles } from './shortlist';
export type { Candidate, ShortlistOptions, TaskText } from './shortlist';
export { CONCEPT_GROUPS, codeWords, relatedWords, singular, splitWords, taskWords } from './terms';
