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

/** A place that will use a piece of new code. */
const USE: JsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'File path exactly as given in the file list.' },
    symbol: { ...nullable('string'), description: 'Listed symbol there, or null.' },
    line: { ...nullable('integer'), description: '1-based line, only when its code was shown.' },
    call: { ...nullable('string'), description: 'The line of code that would use it, or null.' },
    note: { type: 'string', description: 'One line: the change there.' },
  },
  required: ['path', 'symbol', 'line', 'call', 'note'],
  additionalProperties: false,
};

/** A function or file the task needs that does not exist yet. */
const NEW_CODE: JsonSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['function', 'file'] },
    path: {
      type: 'string',
      description:
        'For a function: the listed file it goes in. For a file: the new path, in a folder that holds listed files.',
    },
    name: {
      type: 'string',
      description: 'The new function, or the main thing the new file holds.',
    },
    signature: { ...nullable('string'), description: 'One-line declaration, or null.' },
    purpose: { type: 'string', description: 'One line: what it is for.' },
    afterSymbol: {
      ...nullable('string'),
      description: 'For a function: the listed symbol it comes right after, or null.',
    },
    line: {
      ...nullable('integer'),
      description: 'For a function: the 1-based line it starts at, only when the code was shown.',
    },
    usedIn: { type: 'array', items: USE, description: 'Every place that will use it.' },
    confidence: { type: 'number', description: 'From 0 to 1.' },
  },
  required: [
    'kind',
    'path',
    'name',
    'signature',
    'purpose',
    'afterSymbol',
    'line',
    'usedIn',
    'confidence',
  ],
  additionalProperties: false,
};

/** Reply to a mapping request: ranked targets, new code and a brief per task. */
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
          newCode: {
            type: 'array',
            items: NEW_CODE,
            description: 'New functions or files the task needs; empty if none.',
          },
          brief: { type: 'string', description: 'A short plan for the change.' },
          suggestedSubtasks: { type: 'array', items: { type: 'string' } },
          clarificationQuestion: nullable('string'),
        },
        required: [
          'taskId',
          'targets',
          'newCode',
          'brief',
          'suggestedSubtasks',
          'clarificationQuestion',
        ],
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

/** The corrected place, when the AI fixes an item on re-check. */
const RECHECK_FIX: JsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'A file path exactly as listed.' },
    symbol: {
      ...nullable('string'),
      description:
        'A symbol exactly as listed for that file (for new code: the one it comes after), or null.',
    },
    startLine: { ...nullable('integer'), description: '1-based, inside the file, or null.' },
    endLine: { ...nullable('integer'), description: '1-based, inside the file, or null.' },
  },
  required: ['path', 'symbol', 'startLine', 'endLine'],
  additionalProperties: false,
};

/** Reply to a re-check: what to do with each item the first answer got wrong. */
export const RECHECK_RESPONSE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The item id exactly as given.' },
          decision: {
            type: 'string',
            enum: ['discard', 'fix', 'new_code'],
            description:
              'discard: no real reason; fix: a small slip, corrected in fix; new_code: it does not exist yet and should be added.',
          },
          why: {
            type: 'string',
            description: 'One line: why it was added, or why it is discarded.',
          },
          fix: { anyOf: [RECHECK_FIX, { type: 'null' }] },
        },
        required: ['id', 'decision', 'why', 'fix'],
        additionalProperties: false,
      },
    },
  },
  required: ['answers'],
  additionalProperties: false,
};
