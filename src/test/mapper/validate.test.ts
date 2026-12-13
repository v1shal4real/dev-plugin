import * as assert from 'assert';
import { countLines } from '../../indexer';
import {
  MappingResponseError,
  describeValidation,
  normalizePath,
  parseMappingResponse,
} from '../../mapper';
import type { ValidateOptions } from '../../mapper';
import type { CodeIndex, CodeSymbol, IndexedFile } from '../../models';

function symbol(name: string, startLine: number, endLine: number): CodeSymbol {
  return { name, kind: 'function', exported: true, startLine, endLine };
}

function file(path: string, lineCount: number, symbols: CodeSymbol[] = []): IndexedFile {
  return {
    path,
    language: 'typescript',
    sizeBytes: 100,
    contentHash: path,
    lineCount,
    source: 'tree-sitter',
    symbols,
  };
}

const INDEX: CodeIndex = {
  version: 7,
  builtAt: '2026-12-13T00:00:00Z',
  complete: true,
  skipped: {},
  files: [
    file('src/auth/login.ts', 200, [
      symbol('handleLogin', 12, 40),
      symbol('createSession', 100, 127),
      symbol('AuthService.logout', 150, 170),
    ]),
    file('src/auth/signup.ts', 80, [symbol('createAccount', 20, 60)]),
    file('src/middleware/index.ts', 50, [symbol('registerMiddleware', 5, 30)]),
    file('README.md', 10),
  ],
};

const NOW = new Date('2026-12-13T10:00:00Z');
const OPTIONS: ValidateOptions = { taskIds: ['T-1', 'T-2'], index: INDEX, now: () => NOW };

/** A reply with one result per entry; missing fields get harmless defaults. */
function reply(...results: Record<string, unknown>[]): string {
  return JSON.stringify({
    results: results.map((r) => ({
      targets: [],
      newCode: [],
      brief: 'Do the thing.',
      suggestedSubtasks: [],
      clarificationQuestion: null,
      ...r,
    })),
  });
}

function target(path: string, extra: Record<string, unknown> = {}) {
  return {
    path,
    symbol: null,
    startLine: null,
    endLine: null,
    confidence: 0.8,
    reason: 'why',
    ...extra,
  };
}

suite('Mapping reply', () => {
  test('keeps valid targets, takes symbol lines from the index and sorts by confidence', () => {
    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          target('src/middleware/index.ts', { confidence: 0.64, reason: 'Registration point' }),
          target('src/auth/login.ts', {
            symbol: 'handleLogin',
            startLine: 1,
            endLine: 2,
            confidence: 0.91,
            reason: 'Login handler',
          }),
        ],
        brief: '  Wrap handleLogin with a limiter.  ',
      }),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings, [
      {
        taskId: 'T-1',
        targets: [
          {
            path: 'src/auth/login.ts',
            symbol: 'handleLogin',
            chunks: [{ startLine: 12, endLine: 40, symbolName: 'handleLogin' }],
            confidence: 0.91,
            reason: 'Login handler',
          },
          {
            path: 'src/middleware/index.ts',
            chunks: [],
            confidence: 0.64,
            reason: 'Registration point',
          },
        ],
        newCode: [],
        brief: 'Wrap handleLogin with a limiter.',
        mappedAt: '2026-12-13T10:00:00.000Z',
        indexVersion: 7,
      },
    ]);
    assert.deepStrictEqual(result.missingTaskIds, ['T-2']);
    assert.deepStrictEqual(result.dropped, []);
  });

  test('drops invented paths and symbols, lines outside the file, and targets with no confidence', () => {
    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          target('src/auth/made-up.ts'),
          target('src/auth/login.ts', { symbol: 'rateLimit' }),
          target('src/auth/signup.ts', { startLine: 70, endLine: 90 }),
          target('src/auth/signup.ts', { startLine: 30, endLine: 10 }),
          target('README.md', { confidence: 'high' }),
          target('../secrets.txt'),
          'not an object',
        ],
      }),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].targets, []);
    assert.deepStrictEqual(
      result.dropped.map((d) => [d.path, d.reason]),
      [
        ['src/auth/made-up.ts', 'not a file in the index'],
        ['src/auth/login.ts', 'no such symbol in the file'],
        ['src/auth/signup.ts', 'lines outside the file'],
        ['src/auth/signup.ts', 'lines outside the file'],
        ['README.md', 'no confidence'],
        ['../secrets.txt', 'not a file in the index'],
        [undefined, 'not a file in the index'],
      ],
    );
    assert.ok(result.dropped.every((d) => d.taskId === 'T-1' && d.part === 'target'));
  });

  test('keeps exact lines inside a symbol, a plain line range, and clamps confidence', () => {
    const [mapping] = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          target('src/auth/login.ts', { symbol: 'handleLogin', startLine: 20, endLine: 25 }),
          target('src/auth/signup.ts', { startLine: 5, endLine: null, confidence: 1.7 }),
        ],
      }),
      OPTIONS,
    ).mappings;
    assert.deepStrictEqual(
      mapping.targets.map((t) => [t.path, t.chunks, t.confidence]),
      [
        ['src/auth/signup.ts', [{ startLine: 5, endLine: 5 }], 1],
        ['src/auth/login.ts', [{ startLine: 20, endLine: 25, symbolName: 'handleLogin' }], 0.8],
      ],
    );
  });

  test('forgives small slips in paths and symbol names', () => {
    assert.strictEqual(normalizePath('.\\src\\auth\\login.ts'), 'src/auth/login.ts');
    assert.strictEqual(normalizePath('/src//auth/./login.ts'), 'src/auth/login.ts');
    assert.strictEqual(normalizePath('src/../etc/passwd'), undefined);
    const [mapping] = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          target('./SRC/Auth/Login.ts', { symbol: 'HANDLELOGIN' }),
          target('src/auth/login.ts', { symbol: 'logout' }),
        ],
      }),
      OPTIONS,
    ).mappings;
    assert.deepStrictEqual(
      mapping.targets.map((t) => [t.path, t.symbol]),
      [
        ['src/auth/login.ts', 'handleLogin'],
        ['src/auth/login.ts', 'AuthService.logout'],
      ],
    );
  });

  test('merges repeats of a target into one with several chunks, and keeps at most five', () => {
    const [mapping] = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          target('src/auth/signup.ts', { startLine: 50, endLine: 55, confidence: 0.5 }),
          target('src/auth/signup.ts', { startLine: 10, endLine: 12, confidence: 0.7 }),
          target('src/auth/signup.ts', { startLine: 10, endLine: 12, confidence: 0.6 }),
        ],
      }),
      OPTIONS,
    ).mappings;
    assert.deepStrictEqual(mapping.targets, [
      {
        path: 'src/auth/signup.ts',
        chunks: [
          { startLine: 10, endLine: 12 },
          { startLine: 50, endLine: 55 },
        ],
        confidence: 0.7,
        reason: 'why',
      },
    ]);

    const many = ['handleLogin', 'createSession', 'AuthService.logout'].map((s, i) =>
      target('src/auth/login.ts', { symbol: s, confidence: 0.9 - i / 10 }),
    );
    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [
          ...many,
          target('src/auth/signup.ts', { confidence: 0.5 }),
          target('src/middleware/index.ts', { confidence: 0.4 }),
          target('README.md', { confidence: 0.3 }),
        ],
      }),
      OPTIONS,
    );
    assert.strictEqual(result.mappings[0].targets.length, 5);
    assert.deepStrictEqual(result.dropped, [
      {
        part: 'target',
        path: 'README.md',
        name: undefined,
        reason: 'over the limit',
        taskId: 'T-1',
      },
    ]);
  });

  test('answers for other tasks or the same task twice are dropped; order follows the request', () => {
    const result = parseMappingResponse(
      reply({ taskId: 'T-2' }, { taskId: 'T-9' }, { taskId: 'T-1' }, { taskId: 'T-1' }, {}),
      OPTIONS,
    );
    assert.deepStrictEqual(
      result.mappings.map((m) => m.taskId),
      ['T-1', 'T-2'],
    );
    assert.deepStrictEqual(result.missingTaskIds, []);
    assert.deepStrictEqual(
      result.dropped.map((d) => [d.taskId, d.reason]),
      [
        ['T-9', 'not in this batch'],
        ['T-1', 'answered twice'],
        [undefined, 'not in this batch'],
      ],
    );
  });

  test('reads a reply in a code fence, and refuses one that is not JSON or has no results', () => {
    const fenced = '```json\n' + reply({ taskId: 'T-1' }) + '\n```';
    assert.strictEqual(parseMappingResponse(fenced, OPTIONS).mappings.length, 1);
    assert.throws(
      () => parseMappingResponse('Sure! Here are the targets.', OPTIONS),
      (error: unknown) => error instanceof MappingResponseError && error.reason === 'not_json',
    );
    assert.throws(
      () => parseMappingResponse('{"answers": []}', OPTIONS),
      (error: unknown) => error instanceof MappingResponseError && error.reason === 'wrong_shape',
    );
  });

  test('keeps subtasks and a question only when there are some', () => {
    const result = parseMappingResponse(
      reply(
        {
          taskId: 'T-1',
          suggestedSubtasks: ['  Add the limiter ', '', 42],
          clarificationQuestion: 'Per IP or per account?',
        },
        { taskId: 'T-2', clarificationQuestion: '   ', brief: null },
      ),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].suggestedSubtasks, ['Add the limiter']);
    assert.strictEqual(result.mappings[0].clarificationQuestion, 'Per IP or per account?');
    assert.ok(!('suggestedSubtasks' in result.mappings[1]));
    assert.ok(!('clarificationQuestion' in result.mappings[1]));
    assert.strictEqual(result.mappings[1].brief, '');
  });

  test('a new function is placed at the given line, after a symbol, or at the end of the file', () => {
    const newFunction = (extra: Record<string, unknown>) => ({
      kind: 'function',
      path: 'src/auth/login.ts',
      name: 'checkRateLimit',
      signature: 'async function checkRateLimit(ip: string): Promise<boolean>',
      purpose: 'Blocks an IP after 5 failed logins in 15 minutes',
      afterSymbol: null,
      line: null,
      usedIn: [],
      confidence: 0.8,
      ...extra,
    });
    const lines = (extra: Record<string, unknown>) => {
      const [mapping] = parseMappingResponse(
        reply({ taskId: 'T-1', newCode: [newFunction(extra)] }),
        OPTIONS,
      ).mappings;
      return [mapping.newCode[0].afterSymbol, mapping.newCode[0].line];
    };
    assert.deepStrictEqual(lines({ afterSymbol: 'createSession', line: 128 }), [
      'createSession',
      128,
    ]);
    assert.deepStrictEqual(lines({ afterSymbol: 'createSession' }), ['createSession', 128]);
    assert.deepStrictEqual(lines({ afterSymbol: 'createSession', line: 999 }), [
      'createSession',
      128,
    ]);
    assert.deepStrictEqual(lines({}), [undefined, 201]);
    assert.deepStrictEqual(lines({ afterSymbol: 'noSuchThing' }), [undefined, 201]);

    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        newCode: [
          newFunction({ path: 'src/auth/missing.ts' }),
          newFunction({ name: 'handleLogin' }),
          newFunction({ kind: 'class' }),
          newFunction({ name: '' }),
        ],
      }),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].newCode, []);
    assert.deepStrictEqual(
      result.dropped.map((d) => d.reason),
      [
        'not a file in the index',
        'already exists in the file',
        'not a new function or file',
        'no name or path',
      ],
    );
  });

  test('the places that will use new code must exist; their line falls back to the symbol', () => {
    const [mapping] = parseMappingResponse(
      reply({
        taskId: 'T-1',
        newCode: [
          {
            kind: 'function',
            path: 'src/auth/login.ts',
            name: 'checkRateLimit',
            signature: null,
            purpose: 'Limit login attempts',
            afterSymbol: 'createSession',
            line: null,
            confidence: 0.8,
            usedIn: [
              {
                path: 'src/auth/login.ts',
                symbol: 'handleLogin',
                line: 45,
                call: 'if (!(await checkRateLimit(req.ip))) return tooMany();',
                note: 'Check before the password',
              },
              {
                path: 'src/auth/signup.ts',
                symbol: 'createAccount',
                line: null,
                call: null,
                note: 'Same check',
              },
              { path: 'src/auth/ghost.ts', symbol: null, line: null, call: null, note: 'x' },
              { path: 'src/auth/signup.ts', symbol: 'ghost', line: null, call: null, note: 'x' },
            ],
          },
        ],
      }),
      OPTIONS,
    ).mappings;
    assert.deepStrictEqual(mapping.newCode, [
      {
        kind: 'function',
        path: 'src/auth/login.ts',
        afterSymbol: 'createSession',
        line: 128,
        name: 'checkRateLimit',
        purpose: 'Limit login attempts',
        usedIn: [
          {
            path: 'src/auth/login.ts',
            symbol: 'handleLogin',
            line: 45,
            call: 'if (!(await checkRateLimit(req.ip))) return tooMany();',
            note: 'Check before the password',
          },
          { path: 'src/auth/signup.ts', symbol: 'createAccount', line: 20, note: 'Same check' },
        ],
        confidence: 0.8,
      },
    ]);
  });

  test('a new file must go in an existing folder and must not exist yet', () => {
    const newFile = (path: string) => ({
      kind: 'file',
      path,
      name: 'rateLimiter',
      signature: null,
      purpose: 'Per-IP limiter',
      afterSymbol: null,
      line: null,
      usedIn: [],
      confidence: 0.7,
    });
    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        newCode: [
          newFile('src/middleware/rateLimiter.ts'),
          newFile('src/auth/login.ts'),
          newFile('lib/rateLimiter.ts'),
          newFile('src/../../outside.ts'),
          newFile('src/auth/.env'),
          newFile('src/middleware/rateLimiter.ts'),
        ],
      }),
      OPTIONS,
    );
    assert.deepStrictEqual(
      result.mappings[0].newCode.map((n) => [n.kind, n.path]),
      [['file', 'src/middleware/rateLimiter.ts']],
      'a repeat is kept once',
    );
    assert.deepStrictEqual(
      result.dropped.map((d) => d.reason),
      [
        'the file already exists',
        'its folder does not exist',
        'not a usable path',
        'looks like a secret file',
      ],
    );
  });

  test('describes the result in one line for the log', () => {
    const result = parseMappingResponse(
      reply({
        taskId: 'T-1',
        targets: [target('src/made-up.ts'), target('src/also-made-up.ts'), target('README.md')],
      }),
      OPTIONS,
    );
    assert.strictEqual(
      describeValidation(result),
      'Mapped 1 of 2 tasks (no answer for T-2). Dropped 2 targets: 2 not a file in the index.',
    );
  });

  test('without a line count, any positive line is accepted', () => {
    const unknownLength: CodeIndex = {
      ...INDEX,
      files: [{ ...file('src/a.ts', 0), lineCount: undefined }],
    };
    const [mapping] = parseMappingResponse(
      reply({ taskId: 'T-1', targets: [target('src/a.ts', { startLine: 900, endLine: 905 })] }),
      { ...OPTIONS, index: unknownLength },
    ).mappings;
    assert.deepStrictEqual(mapping.targets[0].chunks, [{ startLine: 900, endLine: 905 }]);
  });
});

suite('Line count', () => {
  test('counts lines with or without a final line break, and Windows endings', () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    assert.strictEqual(countLines(bytes('')), 0);
    assert.strictEqual(countLines(bytes('one')), 1);
    assert.strictEqual(countLines(bytes('one\n')), 1);
    assert.strictEqual(countLines(bytes('one\ntwo')), 2);
    assert.strictEqual(countLines(bytes('one\r\ntwo\r\n')), 2);
    assert.strictEqual(countLines(bytes('\n\n')), 2);
  });
});
