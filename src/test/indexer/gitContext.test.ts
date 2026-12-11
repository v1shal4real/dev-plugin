import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  MAX_COMMIT_MESSAGE_LENGTH,
  attachGitContext,
  describeGitContext,
  parseGitLog,
  readGitContext,
} from '../../indexer';
import type { FileSymbols, GitContext } from '../../indexer';
import type { RecentCommit } from '../../models';

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** Runs git in `cwd` with a fixed identity and none of the user's hooks or signing. */
function git(cwd: string, args: string[], date = new Date().toISOString()): void {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'init.defaultBranch=main',
      ...args,
    ],
    {
      cwd,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: 'ignore',
    },
  );
}

/** Writes `files` and commits them with `message`, dated `date`. */
function commit(repo: string, files: Record<string, string>, message: string, date: string): void {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message], date);
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-git-'));
}

function folder(root: string, name = path.basename(root), index = 0): vscode.WorkspaceFolder {
  return { uri: vscode.Uri.file(root), name, index };
}

/** A repo with history: an old commit, seven on src/app.ts, and one in a sub-package. */
function sampleRepo(): string {
  const repo = tempDir();
  git(repo, ['init', '-q']);
  commit(repo, { 'old.ts': '1' }, 'Old change', daysAgo(40));
  for (let i = 1; i <= 7; i++) {
    commit(repo, { 'src/app.ts': String(i) }, `Change app ${i}`, daysAgo(20 - i));
  }
  commit(
    repo,
    { 'src/app.ts': 'final', 'packages/api/server.ts': 'x' },
    'Add rate limiting to login\n\nLonger explanation that should not be kept.',
    daysAgo(1),
  );
  return repo;
}

const messages = (commits: RecentCommit[] | undefined) => commits?.map((c) => c.message);

suite('Git context', () => {
  test('indexed files get their recent commit messages, newest first', async () => {
    const repo = sampleRepo();
    const context = await readGitContext([folder(repo)]);
    assert.deepStrictEqual(context.skipped, []);
    assert.deepStrictEqual(messages(context.commits.get('src/app.ts')), [
      'Add rate limiting to login', // only the first line of the message
      'Change app 7',
      'Change app 6',
      'Change app 5',
      'Change app 4', // at most 5 per file
    ]);
    assert.deepStrictEqual(messages(context.commits.get('packages/api/server.ts')), [
      'Add rate limiting to login',
    ]);
    assert.strictEqual(context.commits.get('old.ts'), undefined, 'older than 30 days');

    const date = context.commits.get('src/app.ts')?.[0].date ?? '';
    assert.ok(Math.abs(Date.parse(date) - Date.parse(daysAgo(1))) < 5000, date);

    const files: FileSymbols[] = ['src/app.ts', 'old.ts', 'README.md'].map((p) => ({
      path: p,
      language: 'typescript',
      sizeBytes: 0,
      contentHash: '',
      source: 'tree-sitter',
      symbols: [],
    }));
    const attached = attachGitContext(files, context);
    assert.strictEqual(attached, 1);
    assert.strictEqual(files[0].recentCommits?.length, 5);
    assert.strictEqual(files[1].recentCommits, undefined);
    assert.strictEqual(describeGitContext(context, attached), 'Added recent commits to 1 file.');
  });

  test('paths match the walker for a sub-folder of a repo and in multi-root workspaces', async () => {
    const repo = sampleRepo();
    const api = path.join(repo, 'packages', 'api');

    const single = await readGitContext([folder(api)]);
    assert.deepStrictEqual([...single.commits.keys()], ['server.ts']);

    const multi = await readGitContext([folder(api, 'api', 0), folder(repo, 'web', 1)]);
    assert.ok(multi.commits.has('api/server.ts'));
    assert.ok(multi.commits.has('web/src/app.ts'));
    assert.ok(multi.commits.has('web/packages/api/server.ts'));
  });

  test('skips gracefully when a folder is not a git repository', async () => {
    const plain = tempDir();
    fs.writeFileSync(path.join(plain, 'a.ts'), 'x');
    const context = await readGitContext([folder(plain, 'plain')]);
    assert.strictEqual(context.commits.size, 0);
    assert.deepStrictEqual(context.skipped, [{ folder: 'plain', reason: 'not a git repository' }]);
    assert.strictEqual(
      describeGitContext(context, 0),
      'Added recent commits to 0 files. No git history for plain: not a git repository.',
    );
  });

  test('skips gracefully when git is not installed', async () => {
    const repo = sampleRepo();
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    try {
      const context = await readGitContext([folder(repo, 'repo')]);
      assert.deepStrictEqual(context.skipped, [{ folder: 'repo', reason: 'git is not installed' }]);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test('skips repos with no commits yet and folders that are not on disk', async () => {
    const empty = tempDir();
    git(empty, ['init', '-q']);
    const remote = { uri: vscode.Uri.from({ scheme: 'memfs', path: '/x' }), name: 'mem', index: 1 };
    const context = await readGitContext([folder(empty, 'empty'), remote]);
    assert.deepStrictEqual(context.skipped, [
      { folder: 'empty', reason: 'no commits yet' },
      { folder: 'mem', reason: 'not a local folder' },
    ]);
  });

  test('stops when cancelled', async () => {
    const source = new vscode.CancellationTokenSource();
    source.cancel();
    const context = await readGitContext([folder(sampleRepo())], { token: source.token });
    assert.ok(context.cancelled);
    assert.strictEqual(context.commits.size, 0);
  });

  test('parses git log output, including quoted paths and long subjects', () => {
    const long = 'x'.repeat(300);
    const output = [
      '\x1e2026-12-10T10:00:00+08:00\tFix "login"\n\nsrc/a.ts\n"tab\\there.ts"\n',
      `\x1e2026-12-09T10:00:00+08:00\t${long}\n\nsrc/a.ts\n`,
      '\x1e2026-12-08T10:00:00+08:00\tThird\n\nsrc/a.ts\n',
    ].join('');
    const commits: GitContext['commits'] = new Map();
    parseGitLog(output, 'web/', 2, commits);
    assert.deepStrictEqual([...commits.keys()].sort(), ['web/src/a.ts', 'web/tab\there.ts'].sort());
    const a = commits.get('web/src/a.ts') ?? [];
    assert.deepStrictEqual(
      a.map((c) => c.date),
      ['2026-12-10T10:00:00+08:00', '2026-12-09T10:00:00+08:00'],
    );
    assert.strictEqual(a[0].message, 'Fix "login"');
    assert.strictEqual(a[1].message.length, MAX_COMMIT_MESSAGE_LENGTH);
    assert.ok(a[1].message.endsWith('…'));
  });
});
