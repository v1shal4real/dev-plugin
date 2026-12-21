import * as assert from 'assert';
import type { Task, TaskMapping } from '../../models';
import { describeChunk, escapeHtml, parseModalMessage, renderTaskModal } from '../../views';

const NONCE = 'abc123';

function task(changes: Partial<Task> = {}): Task {
  return {
    id: 'T-1',
    boardId: 'b1',
    title: 'Add rate limiting to the login endpoint',
    expectedOutcome: 'At most 5 failed attempts per IP per 15 minutes.',
    acceptanceCriteria: ['Returns 429 after 5 failed attempts', 'Counter resets after 15 minutes'],
    sourceRow: 2,
    status: 'mapped',
    progress: 72,
    ...changes,
  };
}

function mapping(changes: Partial<TaskMapping> = {}): TaskMapping {
  return {
    taskId: 'T-1',
    brief: 'Wrap handleLogin() with a per-IP limiter.',
    targets: [
      {
        path: 'src/auth/login.ts',
        symbol: 'handleLogin',
        chunks: [{ startLine: 42, endLine: 88 }],
        confidence: 0.91,
        reason: 'The login handler.',
      },
      {
        path: 'src/middleware/index.ts',
        chunks: [
          { startLine: 10, endLine: 31 },
          { startLine: 50, endLine: 50 },
        ],
        confidence: 0.6,
        reason: 'Where middleware is registered.',
        correction: {
          said: 'symbol registerAll in src/middleware/index.ts',
          problem: 'no such symbol in the file',
          why: 'Meant the default export.',
        },
      },
    ],
    newCode: [
      {
        kind: 'function',
        path: 'src/auth/login.ts',
        name: 'checkRateLimit',
        signature: 'function checkRateLimit(ip: string): Promise<boolean>',
        purpose: 'Counts failed attempts per IP.',
        line: 90,
        confidence: 0.8,
        usedIn: [
          {
            path: 'src/auth/login.ts',
            symbol: 'handleLogin',
            line: 45,
            call: 'if (!(await checkRateLimit(ip))) return;',
            note: 'Stop early when over the limit.',
          },
        ],
      },
    ],
    mappedAt: '2026-12-18T05:00:00.000Z',
    indexVersion: 3,
    ...changes,
  };
}

const render = (t: Task, m?: TaskMapping, boardName = 'Sprint 4') =>
  renderTaskModal({ task: t, mapping: m, boardName }, NONCE);

suite('Task modal page', () => {
  test('shows the task details, status, assignee and board', () => {
    const html = render(task({ assignee: 'vishal', notes: 'Ask security first.' }), mapping());
    for (const text of [
      '<h1>Add rate limiting to the login endpoint</h1>',
      'Sprint 4 <span class="sep">/</span> T-1',
      'At most 5 failed attempts per IP per 15 minutes.',
      'Wrap handleLogin() with a per-IP limiter.',
      '<li>Returns 429 after 5 failed attempts</li>',
      '<li>Counter resets after 15 minutes</li>',
      '<span class="lozenge green">Mapped</span>',
      'vishal',
      'Ask security first.',
      '>Map again<',
    ]) {
      assert.ok(html.includes(text), `missing: ${text}`);
    }
  });

  test('lists targets in rank order with lines, confidence, Open buttons and corrections', () => {
    const html = render(task(), mapping());
    const first = html.indexOf('src/auth/login.ts <span class="sep">›</span> handleLogin');
    const second = html.indexOf('src/middleware/index.ts');
    assert.ok(first > 0 && second > first, 'targets in rank order');
    assert.ok(html.includes('L42–88'));
    assert.ok(html.includes('L10–31, L50 (2 chunks)'));
    assert.ok(html.includes('91% sure') && html.includes('60% sure'));
    assert.ok(html.includes('data-action="openTarget" data-index="0"'));
    assert.ok(html.includes('data-action="openTarget" data-index="1"'));
    assert.strictEqual(html.match(/>Corrected</g)?.length, 1);
    assert.ok(html.includes('Meant the default export.'));
  });

  test('shows new code with where it will be used', () => {
    const html = render(task(), mapping());
    assert.ok(html.includes('New function <code>checkRateLimit</code>'));
    assert.ok(html.includes('at L90'));
    assert.ok(html.includes('function checkRateLimit(ip: string): Promise&lt;boolean&gt;'));
    assert.ok(html.includes('Used in'));
    assert.ok(html.includes('if (!(await checkRateLimit(ip))) return;'));
  });

  test('shows the progress bar, clamped to 0–100', () => {
    assert.ok(render(task({ progress: 72 })).includes('<progress max="100" value="72"'));
    assert.ok(render(task({ progress: 140 })).includes('value="100"'));
  });

  test('says "No criteria" instead of a progress bar when the task has none', () => {
    for (const acceptanceCriteria of [undefined, []]) {
      const html = render(task({ acceptanceCriteria }));
      assert.ok(html.includes('No criteria'));
      assert.ok(!html.includes('<progress'));
    }
  });

  test('an unmapped task says so and offers to map it', () => {
    const html = render(task({ status: 'not_mapped' }));
    assert.ok(html.includes('Not mapped yet.'));
    assert.ok(html.includes('class="primary" data-action="mapTask">Map this task<'));
    assert.ok(!html.includes('<h2>Targets</h2>'));
  });

  test('shows why a task needs review, and the AI question', () => {
    const html = render(
      task({ status: 'needs_review', mappingNote: 'Best match is only 40% sure.' }),
      mapping({ clarificationQuestion: 'Which login: web or API?', targets: [] }),
    );
    assert.ok(html.includes('<strong>Needs review:</strong> Best match is only 40% sure.'));
    assert.ok(html.includes('<strong>The AI asks:</strong> Which login: web or API?'));
    assert.ok(html.includes('No existing code found for this task.'));
    assert.ok(html.includes('<span class="lozenge yellow">Needs Review</span>'));
  });

  test('turns the map button off while the task is mapping', () => {
    assert.ok(
      render(task({ status: 'mapping' })).includes('data-action="mapTask" disabled>Mapping…<'),
    );
  });

  test('escapes every task and AI value, so none of it can run', () => {
    const evil = '<img src=x onerror="alert(1)">';
    const html = render(
      task({
        title: evil,
        expectedOutcome: evil,
        acceptanceCriteria: [evil],
        notes: evil,
        id: evil,
      }),
      mapping({
        brief: evil,
        targets: [{ path: evil, symbol: evil, chunks: [], confidence: 1, reason: evil }],
        newCode: [],
      }),
      evil,
    );
    assert.ok(!html.includes('<img'), 'no raw tag from the data');
    assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  });

  test('allows only its own style and script', () => {
    const html = render(task(), mapping());
    assert.ok(
      html.includes(
        `content="default-src 'none'; style-src 'nonce-${NONCE}'; script-src 'nonce-${NONCE}'"`,
      ),
    );
    assert.ok(!html.includes('unsafe-inline'));
    assert.strictEqual(html.match(/<script/g)?.length, 1);
    assert.ok(html.includes(`<script nonce="${NONCE}">`));
    assert.ok(!/\sstyle="/.test(html), 'no inline style attributes (the policy would block them)');
  });

  test('shows the status buttons that apply, with one main button', () => {
    const buttons = (status: Task['status']) =>
      [
        ...render(task({ status }), mapping()).matchAll(
          /<button class="(\w+)" data-action="(\w+)"(?: data-transition="(\w+)")?/g,
        ),
      ]
        .filter((m) => m[2] !== 'openTarget')
        .map((m) => `${m[1] === 'primary' ? '*' : ''}${m[3] ?? m[2]}`);

    assert.deepStrictEqual(buttons('mapped'), ['*startWork', 'mapTask']);
    assert.deepStrictEqual(buttons('to_do'), ['*startWork', 'mapTask']);
    assert.deepStrictEqual(buttons('needs_review'), ['*mapTask', 'startWork']);
    assert.deepStrictEqual(buttons('in_development'), ['*submitForReview', 'mapTask']);
    assert.deepStrictEqual(buttons('in_review'), ['*approve', 'requestChanges', 'mapTask']);
    assert.deepStrictEqual(buttons('done'), ['mapTask']);
    assert.deepStrictEqual(buttons('mapping'), ['mapTask']);
    assert.ok(render(task({ status: 'in_review' })).includes('>Request Changes</button>'));
  });

  test('escapeHtml and describeChunk', () => {
    assert.strictEqual(escapeHtml(`a&b<c>"d'`), 'a&amp;b&lt;c&gt;&quot;d&#39;');
    assert.strictEqual(describeChunk({ startLine: 4, endLine: 4 }), 'L4');
    assert.strictEqual(describeChunk({ startLine: 4, endLine: 9 }), 'L4–9');
  });

  test('accepts only the messages the page sends', () => {
    const allowed = { targetCount: 2, status: 'in_review' as const };
    assert.deepStrictEqual(parseModalMessage({ type: 'mapTask' }, allowed), { type: 'mapTask' });
    assert.deepStrictEqual(parseModalMessage({ type: 'openTarget', index: 1 }, allowed), {
      type: 'openTarget',
      index: 1,
    });
    assert.deepStrictEqual(parseModalMessage({ type: 'transition', id: 'approve' }, allowed), {
      type: 'transition',
      id: 'approve',
    });
    for (const bad of [
      undefined,
      null,
      'mapTask',
      { type: 'runCommand', command: 'workbench.action.terminal.new' },
      { type: 'openTarget', index: 2 },
      { type: 'openTarget', index: -1 },
      { type: 'openTarget', index: 0.5 },
      { type: 'openTarget', index: '0' },
      { type: 'transition', id: 'startWork' },
      { type: 'transition', id: 'deleteEverything' },
      { type: 'transition' },
    ]) {
      assert.strictEqual(parseModalMessage(bad, allowed), undefined, JSON.stringify(bad));
    }
  });
});
