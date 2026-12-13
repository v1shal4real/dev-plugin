import * as assert from 'assert';
import { existsSync, rmSync } from 'fs';
import * as vscode from 'vscode';
import { CodeSharingConsent, decideCodeSharing, describeCodeSharing, stricterMode } from '../../ai';
import type { AiTarget, CodeSharingAnswer, CodeSharingQuestion } from '../../ai';
import { CONFIG_SECTION, SETTING_KEYS } from '../../constants';
import { getCodeSharingMode } from '../../settings';
import { MemoryStorage } from '../helpers/memoryStorage';

const ANTHROPIC: AiTarget = { provider: 'anthropic' };
const OPENAI: AiTarget = { provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' };
const OLLAMA: AiTarget = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
const FILES = ['src/auth/login.ts', 'src/middleware/index.ts'];

/** Answers with `answer` and records every question. */
function asker(answer: CodeSharingAnswer | undefined) {
  const questions: CodeSharingQuestion[] = [];
  return {
    questions,
    ask: (question: CodeSharingQuestion) => {
      questions.push(question);
      return Promise.resolve(answer);
    },
  };
}

suite('Code sharing', () => {
  test('off never sends code and never asks, even to a local service', async () => {
    for (const target of [ANTHROPIC, OLLAMA]) {
      const { ask, questions } = asker('once');
      const consent = new CodeSharingConsent(new MemoryStorage());
      const decision = await decideCodeSharing({
        mode: 'off',
        target,
        consent,
        files: FILES,
        purpose: 'to map 2 tasks',
        ask,
      });
      assert.deepStrictEqual(decision, { allowed: false, reason: 'off' });
      assert.strictEqual(questions.length, 0);
    }
  });

  test('on request asks first, naming the service, the files and why', async () => {
    const { ask, questions } = asker('once');
    const consent = new CodeSharingConsent(new MemoryStorage());
    const request = { mode: 'onRequest', target: ANTHROPIC, consent, files: FILES, ask } as const;
    const decision = await decideCodeSharing({ ...request, purpose: 'to map 2 tasks' });
    assert.deepStrictEqual(decision, { allowed: true, reason: 'allowed-once' });
    assert.deepStrictEqual(questions, [
      { service: 'Anthropic (Claude)', files: FILES, purpose: 'to map 2 tasks' },
    ]);
    await decideCodeSharing({ ...request, purpose: 'again' });
    assert.strictEqual(questions.length, 2, '"Allow once" is asked again next time');
  });

  test('"Always for this workspace" is remembered per service', async () => {
    const storage = new MemoryStorage();
    const first = asker('workspace');
    const consent = new CodeSharingConsent(storage);
    const base = { mode: 'onRequest', consent, files: FILES, purpose: 'to map' } as const;
    assert.deepStrictEqual(
      await decideCodeSharing({ ...base, target: ANTHROPIC, ask: first.ask }),
      { allowed: true, reason: 'allowed-for-workspace' },
    );

    const later = asker('no');
    const reloaded = new CodeSharingConsent(storage);
    assert.deepStrictEqual(
      await decideCodeSharing({ ...base, consent: reloaded, target: ANTHROPIC, ask: later.ask }),
      { allowed: true, reason: 'allowed-for-workspace' },
    );
    assert.strictEqual(later.questions.length, 0, 'not asked again in this workspace');
    assert.deepStrictEqual(
      await decideCodeSharing({ ...base, consent: reloaded, target: OPENAI, ask: later.ask }),
      { allowed: false, reason: 'declined' },
      'a yes for Anthropic is not a yes for OpenAI',
    );

    await reloaded.forgetAll();
    assert.strictEqual(reloaded.isAllowed(ANTHROPIC), false);
  });

  test('"No" or closing the box sends the outline only', async () => {
    for (const answer of ['no', undefined] as const) {
      const { ask } = asker(answer);
      const decision = await decideCodeSharing({
        mode: 'onRequest',
        target: ANTHROPIC,
        consent: new CodeSharingConsent(new MemoryStorage()),
        files: FILES,
        purpose: 'to map',
        ask,
      });
      assert.deepStrictEqual(decision, { allowed: false, reason: 'declined' });
    }
  });

  test('always and local services send without asking; with no files nothing is asked', async () => {
    const { ask, questions } = asker('no');
    const consent = new CodeSharingConsent(new MemoryStorage());
    const base = { consent, files: FILES, purpose: 'to map', ask };
    assert.deepStrictEqual(await decideCodeSharing({ ...base, mode: 'always', target: OPENAI }), {
      allowed: true,
      reason: 'always',
    });
    assert.deepStrictEqual(
      await decideCodeSharing({ ...base, mode: 'onRequest', target: OLLAMA }),
      { allowed: true, reason: 'local' },
    );
    assert.deepStrictEqual(
      await decideCodeSharing({ ...base, mode: 'onRequest', target: ANTHROPIC, files: [] }),
      { allowed: false, reason: 'declined' },
    );
    assert.strictEqual(questions.length, 0);
  });

  test('says in one line what was sent and why', () => {
    assert.strictEqual(
      describeCodeSharing({ allowed: true, reason: 'allowed-once' }, ANTHROPIC, FILES),
      'Sent code from 2 files to Anthropic (Claude) (allowed once): src/auth/login.ts, src/middleware/index.ts',
    );
    assert.strictEqual(
      describeCodeSharing({ allowed: false, reason: 'off' }, ANTHROPIC, []),
      'Sent the outline only to Anthropic (Claude) (code sharing is off).',
    );
    assert.strictEqual(
      describeCodeSharing({ allowed: false, reason: 'declined' }, ANTHROPIC, []),
      'Sent the outline only to Anthropic (Claude) (code was not allowed this time).',
    );
  });

  test('the setting defaults to on request, and a workspace can only make it stricter', async () => {
    const config = () => vscode.workspace.getConfiguration(CONFIG_SECTION);
    const key = SETTING_KEYS.llmCodeSharing;
    const { Global, Workspace } = vscode.ConfigurationTarget;
    // Writing a workspace setting creates sample/.vscode; remove it again if it was not there.
    const dotVscode = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, '.vscode');
    const hadDotVscode = existsSync(dotVscode.fsPath);
    assert.strictEqual(getCodeSharingMode(), 'onRequest');
    assert.strictEqual(stricterMode('always', 'off'), 'off');
    try {
      await config().update(key, 'always', Workspace);
      assert.strictEqual(getCodeSharingMode(), 'onRequest', 'a repo cannot turn sharing up');
      await config().update(key, 'off', Workspace);
      assert.strictEqual(getCodeSharingMode(), 'off', 'a team can turn it off for a repo');
      await config().update(key, undefined, Workspace);
      await config().update(key, 'always', Global);
      assert.strictEqual(getCodeSharingMode(), 'always');
      await config().update(key, 'sometimes', Global);
      assert.strictEqual(getCodeSharingMode(), 'onRequest', 'unknown values count as not set');
    } finally {
      await config().update(key, undefined, Workspace);
      await config().update(key, undefined, Global);
      if (!hadDotVscode) {
        rmSync(dotVscode.fsPath, { recursive: true, force: true });
      }
    }
  });
});
