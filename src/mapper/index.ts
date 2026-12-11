/**
 * AI mapping engine
 *
 * Shortlists likely files locally, batches tasks, calls the LLM and validates returned paths and lines against the index.
 */
export { DEFAULT_SHORTLIST, Shortlister, shortlistFiles } from './shortlist';
export type { Candidate, ShortlistOptions, TaskText } from './shortlist';
export { CONCEPT_GROUPS, codeWords, relatedWords, singular, splitWords, taskWords } from './terms';
