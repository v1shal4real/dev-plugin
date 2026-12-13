import * as assert from 'assert';
import {
  IndexLookup,
  MappingResponseError,
  applyRecheck,
  buildRecheckPrompt,
  describeRecheck,
  editDistance,
  parseMappingResponse,
  recheckItems,
  similarFiles,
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
  version: 3,
  builtAt: '2026-12-13T00:00:00Z',
  complete: true,
  skipped: {},
  files: [
    file('src/auth/login.ts', 200, [
      symbol('handleLogin', 12, 40),
      symbol('createSession', 100, 127),
    ]),
    file('src/auth/signup.ts', 80, [symbol('createAccount', 20, 60)]),
    file('src/middleware/index.ts', 50, [symbol('registerMiddleware', 5, 30)]),
  ],
};

const OPTIONS: ValidateOptions = {
  taskIds: ['T-1'],
  index: INDEX,
  now: () => new Date('2026-12-13T10:00:00Z'),
};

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

/** A first reply for T-1 with these targets and new code, checked against the index. */
function firstPass(targets: unknown[], newCode: unknown[] = []) {
  return parseMappingResponse(
    JSON.stringify({
      results: [
        {
          taskId: 'T-1',
          targets,
          newCode,
          brief: 'Add rate limiting.',
          suggestedSubtasks: [],
          clarificationQuestion: null,
        },
      ],
    }),
    OPTIONS,
  );
}

const answers = (...list: unknown[]) => JSON.stringify({ answers: list });
const answer = (id: string, decision: string, why: string, fix: unknown = null) => ({
  id,
  decision,
  why,
  fix,
});

const WRONG_SYMBOL = target('src/auth/login.ts', { symbol: 'rateLimit', confidence: 0.8 });
const GOOD = target('src/middleware/index.ts', { confidence: 0.7 });

suite('Mapping re-check', () => {
  test('only slips the AI might explain are sent back, each with an id', () => {
    const result = firstPass([
      WRONG_SYMBOL,
      target('src/auth/logon.ts'),
      target('src/auth/signup.ts', { startLine: 70, endLine: 90 }),
      target('src/auth/signup.ts', { confidence: 'high' }),
      GOOD,
    ]);
    const items = recheckItems(result);
    assert.deepStrictEqual(
      items.map((i) => [i.id, i.dropped.reason]),
      [
        ['R1', 'no such symbol in the file'],
        ['R2', 'not a file in the index'],
        ['R3', 'lines outside the file'],
      ],
      '"no confidence" is final',
    );
    assert.deepStrictEqual(
      recheckItems(firstPass([GOOD])),
      [],
      'nothing failed: no second request',
    );
    assert.strictEqual(recheckItems(result, 2).length, 2, 'capped');
  });

  test('the re-check request shows what was said, what was wrong and what the index has', () => {
    const result = firstPass(
      [WRONG_SYMBOL, target('src/auth/logon.ts')],
      [
        {
          kind: 'file',
          path: 'src/middlewares/rateLimiter.ts',
          name: 'rateLimiter',
          signature: null,
          purpose: 'Limiter',
          afterSymbol: null,
          line: null,
          usedIn: [],
          confidence: 0.6,
        },
      ],
    );
    const { system, prompt } = buildRecheckPrompt(recheckItems(result), OPTIONS);
    for (const word of ['discard', 'fix', 'new_code', 'Choose discard when unsure']) {
      assert.ok(system.includes(word), word);
    }
    for (const part of [
      '## Item "R1": a place to change for task "T-1"',
      'You said: {"path":"src/auth/login.ts","symbol":"rateLimit"',
      'Problem: no such symbol in the file.',
      'File src/auth/login.ts (200 lines):\n- handleLogin (function, lines 12-40)\n- createSession (function, lines 100-127)',
      '## Item "R2"',
      'Files with similar names:\nFile src/auth/login.ts (200 lines):',
      '## Item "R3": new code for task "T-1"',
      'Problem: its folder does not exist.',
      'Existing folders nearby:\n- src\n- src/middleware',
    ]) {
      assert.ok(prompt.includes(part), `missing: ${part}\n${prompt}`);
    }
  });

  test('a fixed target is checked again, kept with a lower confidence and flagged', () => {
    const first = firstPass([WRONG_SYMBOL, GOOD]);
    const items = recheckItems(first);
    const result = applyRecheck(
      first,
      items,
      answers(
        answer('R1', 'fix', 'Misnamed the login handler; the limit wraps it', {
          path: 'src/auth/login.ts',
          symbol: 'handleLogin',
          startLine: null,
          endLine: null,
        }),
      ),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].targets, [
      { path: 'src/middleware/index.ts', chunks: [], confidence: 0.7, reason: 'why' },
      {
        path: 'src/auth/login.ts',
        symbol: 'handleLogin',
        chunks: [{ startLine: 12, endLine: 40, symbolName: 'handleLogin' }],
        confidence: 0.8 * 0.75,
        reason: 'why',
        correction: {
          said: 'symbol rateLimit in src/auth/login.ts',
          problem: 'no such symbol in the file',
          why: 'Misnamed the login handler; the limit wraps it',
        },
      },
    ]);
    assert.deepStrictEqual(result.dropped, []);
    assert.deepStrictEqual(result.recheck, {
      fixed: 1,
      madeNewCode: 0,
      discarded: 0,
      failed: 0,
      unanswered: 0,
    });
    assert.strictEqual(first.mappings[0].targets.length, 1, 'the first result is not changed');
  });

  test('no reason: discarded and kept in the log with the AI’s answer', () => {
    const first = firstPass([WRONG_SYMBOL]);
    const result = applyRecheck(
      first,
      recheckItems(first),
      answers(answer('R1', 'discard', 'Guessed from the task title')),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].targets, []);
    assert.strictEqual(result.dropped.length, 1);
    assert.strictEqual(
      result.dropped[0].recheck,
      'discarded on re-check: Guessed from the task title',
    );
    assert.strictEqual(result.recheck.discarded, 1);
  });

  test('a fix that is still wrong, or repeats a kept target, is not used', () => {
    const first = firstPass([WRONG_SYMBOL, target('src/auth/logon.ts'), GOOD]);
    const result = applyRecheck(
      first,
      recheckItems(first),
      answers(
        answer('R1', 'fix', 'Meant the limiter', {
          path: 'src/auth/login.ts',
          symbol: 'stillMadeUp',
          startLine: null,
          endLine: null,
        }),
        answer('R2', 'fix', 'Typo in the file name', {
          path: 'src/middleware/index.ts',
          symbol: null,
          startLine: null,
          endLine: null,
        }),
      ),
      OPTIONS,
    );
    assert.deepStrictEqual(
      result.mappings[0].targets.map((t) => t.path),
      ['src/middleware/index.ts'],
    );
    assert.deepStrictEqual(
      result.dropped.map((d) => d.recheck),
      [
        're-check answer not used: no such symbol in the file',
        're-check answer not used: that place is already a target',
      ],
    );
    assert.strictEqual(result.recheck.failed, 2);
  });

  test('a missing symbol the task needs becomes a flagged new function', () => {
    const first = firstPass([WRONG_SYMBOL]);
    const result = applyRecheck(
      first,
      recheckItems(first),
      answers(
        answer('R1', 'new_code', 'No limiter exists yet; it belongs after createSession', {
          path: 'src/auth/login.ts',
          symbol: 'createSession',
          startLine: null,
          endLine: null,
        }),
      ),
      OPTIONS,
    );
    assert.deepStrictEqual(result.mappings[0].newCode, [
      {
        kind: 'function',
        path: 'src/auth/login.ts',
        afterSymbol: 'createSession',
        line: 128,
        name: 'rateLimit',
        purpose: 'No limiter exists yet; it belongs after createSession',
        usedIn: [],
        confidence: 0.8 * 0.75,
        correction: {
          said: 'symbol rateLimit in src/auth/login.ts',
          problem: 'no such symbol in the file',
          why: 'No limiter exists yet; it belongs after createSession',
        },
      },
    ]);
    assert.strictEqual(result.recheck.madeNewCode, 1);
  });

  test('new code and the places that use it can be fixed too', () => {
    const newFunction = {
      kind: 'function',
      path: 'src/auth/login.ts',
      name: 'checkRateLimit',
      signature: null,
      purpose: 'Limit attempts',
      afterSymbol: 'createSession',
      line: null,
      confidence: 0.8,
      usedIn: [
        { path: 'src/auth/signup.ts', symbol: 'createAcount', line: null, call: null, note: 'x' },
      ],
    };
    const newFile = {
      kind: 'file',
      path: 'src/middlewares/rateLimiter.ts',
      name: 'rateLimiter',
      signature: null,
      purpose: 'Limiter',
      afterSymbol: null,
      line: null,
      usedIn: [],
      confidence: 0.6,
    };
    const first = firstPass([], [newFunction, newFile]);
    const items = recheckItems(first);
    assert.deepStrictEqual(
      items.map((i) => [i.id, i.dropped.part]),
      [
        ['R1', 'usedIn'],
        ['R2', 'newCode'],
      ],
    );
    const result = applyRecheck(
      first,
      items,
      answers(
        answer('R1', 'fix', 'Spelling slip', {
          path: 'src/auth/signup.ts',
          symbol: 'createAccount',
          startLine: null,
          endLine: null,
        }),
        answer('R2', 'fix', 'The folder is called middleware', {
          path: 'src/middleware/rateLimiter.ts',
          symbol: null,
          startLine: null,
          endLine: null,
        }),
      ),
      OPTIONS,
    );
    const [mapping] = result.mappings;
    assert.deepStrictEqual(mapping.newCode[0].usedIn, [
      {
        path: 'src/auth/signup.ts',
        symbol: 'createAccount',
        line: 20,
        note: 'x',
        correction: {
          said: 'a use in createAcount in src/auth/signup.ts',
          problem: 'no such symbol in the file',
          why: 'Spelling slip',
        },
      },
    ]);
    assert.deepStrictEqual(
      mapping.newCode.map((n) => [n.path, n.confidence, n.correction?.why]),
      [
        ['src/auth/login.ts', 0.8, undefined],
        ['src/middleware/rateLimiter.ts', 0.6 * 0.75, 'The folder is called middleware'],
      ],
    );
  });

  test('ignores unknown ids and repeats, counts unanswered items, keeps the target limit', () => {
    const first = firstPass([
      WRONG_SYMBOL,
      target('src/auth/logon.ts'),
      target('src/auth/signup.ts', { confidence: 0.9 }),
    ]);
    const fixTo = (symbolName: string) => ({
      path: 'src/auth/login.ts',
      symbol: symbolName,
      startLine: null,
      endLine: null,
    });
    const result = applyRecheck(
      first,
      recheckItems(first),
      answers(
        answer('R9', 'fix', 'x', fixTo('handleLogin')),
        answer('R1', 'fix', 'first', fixTo('handleLogin')),
        answer('R1', 'fix', 'second', fixTo('createSession')),
      ),
      { ...OPTIONS, maxTargets: 1 },
    );
    assert.deepStrictEqual(result.recheck, {
      fixed: 1,
      madeNewCode: 0,
      discarded: 0,
      failed: 0,
      unanswered: 1,
    });
    assert.deepStrictEqual(
      result.mappings[0].targets.map((t) => t.path),
      ['src/auth/signup.ts'],
    );
    assert.deepStrictEqual(
      result.dropped.map((d) => [d.path, d.reason]),
      [
        ['src/auth/logon.ts', 'not a file in the index'],
        ['src/auth/login.ts', 'over the limit'],
      ],
    );
  });

  test('an unreadable re-check reply throws, so the first result can be kept', () => {
    const first = firstPass([WRONG_SYMBOL]);
    assert.throws(
      () => applyRecheck(first, recheckItems(first), 'I think it is fine.', OPTIONS),
      (e: unknown) => e instanceof MappingResponseError && e.reason === 'not_json',
    );
    assert.throws(
      () => applyRecheck(first, recheckItems(first), '{"results": []}', OPTIONS),
      (e: unknown) => e instanceof MappingResponseError && e.reason === 'wrong_shape',
    );
  });

  test('describes the re-check in one line', () => {
    assert.strictEqual(
      describeRecheck({ fixed: 2, madeNewCode: 1, discarded: 3, failed: 0, unanswered: 0 }),
      'Re-check: 2 fixed, 1 turned into new code, 3 discarded.',
    );
    assert.strictEqual(
      describeRecheck({ fixed: 0, madeNewCode: 0, discarded: 0, failed: 0, unanswered: 0 }),
      'Re-check: nothing to change.',
    );
  });

  test('finds files with similar names', () => {
    assert.strictEqual(editDistance('logon', 'login'), 1);
    assert.strictEqual(editDistance('', 'abc'), 3);
    const lookup = new IndexLookup(INDEX);
    assert.deepStrictEqual(
      similarFiles('src/auth/logon.ts', lookup).map((f) => f.path),
      ['src/auth/login.ts', 'src/auth/signup.ts'],
    );
    assert.deepStrictEqual(
      similarFiles('lib/index.js', lookup).map((f) => f.path),
      ['src/middleware/index.ts'],
    );
  });
});
