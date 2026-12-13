/**
 * The JSON shapes we ask the model to answer in (spec: Appendix B).
 * Every object lists all its fields as required and forbids extra ones, as
 * structured output needs; a field the model may leave out is `null` instead.
 * Number ranges (confidence 0–1, progress 0–100) cannot be stated in the
 * schema, so whoever reads the reply checks them.
 */
import type { JsonSchema } from './llmProvider';

const nullable = (type: string): JsonSchema => ({ anyOf: [{ type }, { type: 'null' }] });

/** One file (and optionally one symbol or line range) a task touches. */
const TARGET: JsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'File path exactly as given in the file list.' },
    symbol: {
      ...nullable('string'),
      description: 'Symbol name exactly as given in the file list, or null for the whole file.',
    },
    startLine: { ...nullable('integer'), description: '1-based first line, or null.' },
    endLine: { ...nullable('integer'), description: '1-based last line, or null.' },
    confidence: { type: 'number', description: 'From 0 to 1.' },
    reason: { type: 'string', description: 'One line: why this target.' },
  },
  required: ['path', 'symbol', 'startLine', 'endLine', 'confidence', 'reason'],
  additionalProperties: false,
};

/** Reply to a mapping request: ranked targets and a brief per task. */
export const MAPPING_RESPONSE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          targets: { type: 'array', items: TARGET, description: 'Most likely first.' },
          brief: { type: 'string', description: 'A short plan for the change.' },
          suggestedSubtasks: { type: 'array', items: { type: 'string' } },
          clarificationQuestion: nullable('string'),
        },
        required: ['taskId', 'targets', 'brief', 'suggestedSubtasks', 'clarificationQuestion'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
};

/** Reply to a progress request: how far a task is, judged from changed symbols. */
export const PROGRESS_RESPONSE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    progress: { type: 'integer', description: 'From 0 to 100.' },
    note: { type: 'string', description: 'One line on what is done and what is left.' },
    criteriaResults: {
      type: 'array',
      items: {
        type: 'object',
        properties: { criterion: { type: 'string' }, met: { type: 'boolean' } },
        required: ['criterion', 'met'],
        additionalProperties: false,
      },
    },
  },
  required: ['progress', 'note', 'criteriaResults'],
  additionalProperties: false,
};
