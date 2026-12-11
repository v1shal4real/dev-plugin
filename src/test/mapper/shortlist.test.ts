import * as assert from 'assert';
import {
  Shortlister,
  relatedWords,
  shortlistFiles,
  singular,
  splitWords,
  taskWords,
} from '../../mapper';
import type { CodeSymbol, IndexedFile } from '../../models';

/** An index entry with just what the shortlist reads. */
function file(
  path: string,
  symbols: (string | [name: string, signature: string])[] = [],
  commits: string[] = [],
): IndexedFile {
  return {
    path,
    language: 'typescript',
    sizeBytes: 100,
    contentHash: path,
    source: symbols.length > 0 ? 'tree-sitter' : 'none',
    symbols: symbols.map((symbol): CodeSymbol => {
      const [name, signature] = typeof symbol === 'string' ? [symbol, undefined] : symbol;
      return { name, kind: 'function', exported: true, startLine: 1, endLine: 2, signature };
    }),
    recentCommits: commits.map((message) => ({ message, date: '2026-12-01T00:00:00Z' })),
  };
}

/** A small web app with an auth area, billing, utilities, docs and tests. */
const REPO: IndexedFile[] = [
  file('src/auth/AuthService.ts', [
    'AuthService',
    ['AuthService.signIn', 'signIn(email: string, password: string): Promise<Session>'],
    'AuthService.signOut',
    'AuthService.verifyPassword',
  ]),
  file('src/auth/session.ts', ['createSession', 'destroySession', 'SessionStore']),
  file('src/auth/jwt.ts', ['signToken', 'verifyToken']),
  file('src/components/LoginForm.tsx', ['LoginForm', 'LoginFormProps']),
  file('src/routes/loginRoute.ts', ['loginRoute']),
  file('src/billing/invoice.ts', ['createInvoice', 'InvoiceLine']),
  file('src/billing/stripeClient.ts', ['StripeClient', 'StripeClient.charge']),
  file('src/utils/format.ts', ['formatDate', 'formatCurrency']),
  file('src/utils/logger.ts', ['logger', 'createLogger']),
  file('src/components/Button.tsx', ['Button', 'ButtonProps']),
  file('src/services/reportService.ts', ['ReportService', 'ReportService.build']),
  file('src/db/userRepository.ts', ['UserRepository', 'UserRepository.findByEmail']),
  file('src/test/auth.test.ts', ['login works']),
  file('README.md'),
  file('package.json'),
];

const paths = (task: Parameters<Shortlister['shortlist']>[0], files = REPO) =>
  shortlistFiles(task, files).map((candidate) => candidate.file.path);

suite('Shortlist: words', () => {
  test('splits code names into lower-case words', () => {
    assert.deepStrictEqual(splitWords('LoginForm'), ['login', 'form']);
    assert.deepStrictEqual(splitWords('verify_password'), ['verify', 'password']);
    assert.deepStrictEqual(splitWords('HTTPServer'), ['http', 'server']);
    assert.deepStrictEqual(splitWords('src/auth/AuthService.ts'), [
      'src',
      'auth',
      'auth',
      'service',
      'ts',
    ]);
    assert.deepStrictEqual(splitWords('user-settings v2'), ['user', 'setting', 'v2']);
  });

  test('plural words become singular', () => {
    assert.strictEqual(singular('users'), 'user');
    assert.strictEqual(singular('entries'), 'entry');
    assert.strictEqual(singular('class'), 'class');
    assert.strictEqual(singular('status'), 'status');
  });

  test('task words drop filler, repeats, and join "log in" into "login"', () => {
    assert.deepStrictEqual(taskWords('Fix the bug where users cannot log in to the dashboard'), [
      'user',
      'login',
      'dashboard',
    ]);
    assert.deepStrictEqual(taskWords('Add a Sign-Up page; sign up should email the user'), [
      'signup',
      'page',
      'email',
      'user',
    ]);
  });

  test('related words cover the same area of code', () => {
    const login = relatedWords('login');
    for (const word of ['auth', 'session', 'password', 'signin']) {
      assert.ok(login.includes(word), word);
    }
    assert.ok(relatedWords('authenticated').includes('login'));
    assert.deepStrictEqual(relatedWords('zebra'), []);
  });
});

suite('Shortlist: ranking', () => {
  test('a login task includes the auth files and leaves unrelated files out', () => {
    const result = paths({
      title: 'Users cannot log in after a password reset',
      expectedOutcome: 'Login works with the new password and the user gets a session',
    });

    for (const expected of [
      'src/auth/AuthService.ts',
      'src/auth/session.ts',
      'src/components/LoginForm.tsx',
      'src/routes/loginRoute.ts',
    ]) {
      assert.ok(result.includes(expected), `${expected} should be shortlisted: ${result}`);
    }
    for (const unrelated of [
      'src/billing/invoice.ts',
      'src/billing/stripeClient.ts',
      'src/utils/format.ts',
      'src/components/Button.tsx',
      'src/services/reportService.ts',
      'package.json',
    ]) {
      assert.ok(!result.includes(unrelated), `${unrelated} should be left out: ${result}`);
    }
    assert.ok(
      result.indexOf('src/auth/AuthService.ts') < 3,
      `AuthService should be near the top: ${result}`,
    );
  });

  test('"auth" in a task finds authentication code by prefix and related words', () => {
    const result = paths({ title: 'Harden authentication' });
    assert.deepStrictEqual(result.slice(0, 1), ['src/auth/AuthService.ts']);
    assert.ok(result.includes('src/auth/jwt.ts'));
    assert.ok(!result.includes('src/billing/invoice.ts'));
  });

  test('a billing task finds billing files, not auth', () => {
    const result = paths({ title: 'Invoices show the wrong currency' });
    assert.strictEqual(result[0], 'src/billing/invoice.ts');
    assert.ok(result.includes('src/utils/format.ts'), 'formatCurrency matches "currency"');
    assert.ok(!result.some((path) => path.startsWith('src/auth/')), String(result));
  });

  test('reports which words and symbols matched', () => {
    const [top] = shortlistFiles({ title: 'Verify the password on sign in' }, REPO);
    assert.strictEqual(top.file.path, 'src/auth/AuthService.ts');
    assert.ok(top.words.includes('password'));
    assert.ok(top.symbols.includes('AuthService.verifyPassword'), String(top.symbols));
    assert.ok(top.score > 0);
  });

  test('rare words count for more than words found everywhere', () => {
    const files = [
      ...Array.from({ length: 20 }, (_, n) => file(`src/services/thing${n}Service.ts`)),
      file('src/export/csvExport.ts', ['exportCsv']),
    ];
    const [top] = shortlistFiles({ title: 'CSV export service is slow' }, files);
    assert.strictEqual(top.file.path, 'src/export/csvExport.ts');
  });

  test('title words weigh more than notes', () => {
    const files = [file('src/search/searchIndex.ts'), file('src/upload/uploader.ts')];
    const result = paths(
      { title: 'Search is broken', notes: 'Started after the upload change' },
      files,
    );
    assert.deepStrictEqual(result, ['src/search/searchIndex.ts', 'src/upload/uploader.ts']);
  });

  test('recent commit messages help find a file', () => {
    const files = [
      file('src/core/engine.ts', ['run'], ['Throttle webhook retries']),
      file('src/core/other.ts', ['run']),
    ];
    assert.deepStrictEqual(paths({ title: 'Webhook retries flood the queue' }, files), [
      'src/core/engine.ts',
    ]);
  });

  test('nothing matching gives an empty shortlist', () => {
    assert.deepStrictEqual(paths({ title: 'Improve it' }), []);
    assert.deepStrictEqual(paths({ title: 'Quantum flux capacitor' }), []);
    assert.deepStrictEqual(shortlistFiles({ title: 'login' }, []), []);
  });

  test('keeps at most maxFiles and drops weak matches', () => {
    const files = Array.from({ length: 50 }, (_, n) => file(`src/auth/login${n}.ts`));
    const shortlister = new Shortlister(files);
    assert.strictEqual(shortlister.shortlist({ title: 'login' }).length, 25);
    assert.strictEqual(shortlister.shortlist({ title: 'login' }, { maxFiles: 5 }).length, 5);

    const strongAndWeak = [
      file('src/login/LoginPage.tsx', ['LoginPage']),
      file('docs/misc.md', [], ['Mention session once']),
    ];
    assert.deepStrictEqual(paths({ title: 'Login page' }, strongAndWeak), [
      'src/login/LoginPage.tsx',
    ]);
  });

  test('ties are broken by path, so the result is stable', () => {
    const files = [file('b/login.ts'), file('a/login.ts'), file('c/login.ts')];
    assert.deepStrictEqual(paths({ title: 'login' }, files), [
      'a/login.ts',
      'b/login.ts',
      'c/login.ts',
    ]);
  });

  test('is fast on a 5,000-file index', function () {
    this.timeout(10_000);
    const areas = ['auth', 'billing', 'search', 'upload', 'report', 'user', 'admin', 'cache'];
    const files = Array.from({ length: 5000 }, (_, n) => {
      const area = areas[n % areas.length];
      return file(`src/${area}/module${n}/${area}Handler${n}.ts`, [
        `${area}Handler${n}`,
        [`${area}Service${n}.process`, `process(input: ${area}Input${n}): Promise<void>`],
        `helper${n}`,
      ]);
    });
    const started = Date.now();
    const shortlister = new Shortlister(files);
    for (let n = 0; n < 50; n++) {
      shortlister.shortlist({
        title: `Task ${n}: users cannot log in`,
        expectedOutcome: 'Search results load after upload',
      });
    }
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `building + 50 tasks took ${elapsed} ms`);
  });
});
