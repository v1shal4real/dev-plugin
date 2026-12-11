import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  MAX_SIGNATURE_LENGTH,
  SymbolExtractor,
  describeSymbols,
  extractSymbols,
  symbolLanguage,
} from '../../indexer';
import type { CodeSymbol } from '../../models';

function grammarsDir(): vscode.Uri {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'task-mapper');
  assert.ok(ext, 'extension should be installed in the test host');
  return vscode.Uri.joinPath(ext.extensionUri, 'dist', 'grammars');
}

/** Joins lines with \n, so a test can see which line each symbol is on. */
const lines = (...text: string[]) => text.join('\n');

/** Name → [kind, exported, startLine, endLine]: the shape most tests check. */
function outline(symbols: CodeSymbol[]): Record<string, [string, boolean, number, number]> {
  return Object.fromEntries(
    symbols.map((s) => [s.name, [s.kind, s.exported, s.startLine, s.endLine]]),
  );
}

function signatures(symbols: CodeSymbol[]): Record<string, string | undefined> {
  return Object.fromEntries(symbols.map((s) => [s.name, s.signature]));
}

suite('Symbol extractor', () => {
  let extractor: SymbolExtractor;

  suiteSetup(() => {
    extractor = new SymbolExtractor(grammarsDir());
  });
  suiteTeardown(() => extractor.dispose());

  const extract = async (file: string, text: string) => {
    const symbols = await extractor.extract(file, text);
    assert.ok(symbols, `${file} should be supported`);
    return symbols;
  };

  test('knows which files it can read', () => {
    for (const file of [
      'a.ts',
      'a.d.ts',
      'a.mts',
      'a.cts',
      'a.tsx',
      'a.js',
      'a.mjs',
      'a.cjs',
      'A.JSX',
    ]) {
      assert.ok(extractor.supports(file), file);
    }
    for (const file of ['a.py', 'a.json', 'README.md', 'Makefile', 'a.ts.bak']) {
      assert.ok(!extractor.supports(file), file);
    }
    assert.strictEqual(symbolLanguage('src/app.tsx'), 'typescript');
    assert.strictEqual(symbolLanguage('src/app.jsx'), 'javascript');
    assert.strictEqual(symbolLanguage('main.py'), undefined);
  });

  test('returns undefined for a language it cannot read', async () => {
    assert.strictEqual(await extractor.extract('main.py', 'def main():\n  pass\n'), undefined);
  });

  test('reads top-level TypeScript declarations with kind, export flag and line range', async () => {
    const symbols = await extract(
      'src/shapes.ts',
      lines(
        "import { x } from './x';", // 1
        'export interface Shape {', // 2
        '  area(): number;', // 3
        '}', // 4
        'export type Unit = "cm" | "in";', // 5
        'export enum Color {', // 6
        '  Red = 1,', // 7
        '}', // 8
        'export function area(shape: Shape): number {', // 9
        '  return shape.area();', // 10
        '}', // 11
        'async function* load<T>(url: string): AsyncGenerator<T> {', // 12
        '}', // 13
        'export const MAX_SIDES = 12;', // 14
        'const internal = 3;', // 15
        'export const double = (n: number): number =>', // 16
        '  n * 2;', // 17
        'const helper = function (a: string) {', // 18
        '  return a;', // 19
        '};', // 20
        'let { a, b } = x;', // 21
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      Shape: ['interface', true, 2, 4],
      Unit: ['type', true, 5, 5],
      Color: ['type', true, 6, 8],
      area: ['function', true, 9, 11],
      load: ['function', false, 12, 13],
      MAX_SIDES: ['variable', true, 14, 14],
      double: ['function', true, 16, 17],
      helper: ['function', false, 18, 20],
    });
    assert.deepStrictEqual(signatures(symbols), {
      Shape: 'interface Shape',
      Unit: 'type Unit = "cm" | "in"',
      Color: 'enum Color',
      area: 'function area(shape: Shape): number',
      load: 'async function* load<T>(url: string): AsyncGenerator<T>',
      MAX_SIDES: 'const MAX_SIDES',
      double: 'const double = (n: number): number =>',
      helper: 'const helper = function (a: string)',
    });
  });

  test('reads class members as Class.member, exported only when public', async () => {
    const symbols = await extract(
      'src/service.ts',
      lines(
        '@Injectable()', // 1
        'export class UserService extends Base implements Api {', // 2
        '  private cache = new Map<string, User>();', // 3
        '  static instances: number;', // 4
        '  #secret = 1;', // 5
        '  constructor(private readonly db: Db) {', // 6
        '    super();', // 7
        '  }', // 8
        '  async find(id: string): Promise<User> {', // 9
        '    return this.db.get(id);', // 10
        '  }', // 11
        '  protected log(message: string) {}', // 12
        '  onSave = (user: User): void => {', // 13
        '  };', // 14
        '  get size(): number {', // 15
        '    return 0;', // 16
        '  }', // 17
        '}', // 18
        'abstract class Repo {', // 19
        '  abstract save(item: Item): void;', // 20
        '}', // 21
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      UserService: ['class', true, 1, 18],
      'UserService.cache': ['variable', false, 3, 3],
      'UserService.instances': ['variable', true, 4, 4],
      'UserService.#secret': ['variable', false, 5, 5],
      'UserService.constructor': ['method', true, 6, 8],
      'UserService.find': ['method', true, 9, 11],
      'UserService.log': ['method', false, 12, 12],
      'UserService.onSave': ['method', true, 13, 14],
      'UserService.size': ['method', true, 15, 17],
      Repo: ['class', false, 19, 21],
      'Repo.save': ['method', false, 20, 20],
    });
    const sig = signatures(symbols);
    assert.strictEqual(sig.UserService, 'class UserService extends Base implements Api');
    assert.strictEqual(sig['UserService.cache'], 'private cache');
    assert.strictEqual(sig['UserService.instances'], 'static instances: number');
    assert.strictEqual(sig['UserService.find'], 'async find(id: string): Promise<User>');
    assert.strictEqual(sig['UserService.onSave'], 'onSave = (user: User): void =>');
    assert.strictEqual(sig['Repo.save'], 'abstract save(item: Item): void');
  });

  test('applies export lists, default exports, overloads and declare', async () => {
    const symbols = await extract(
      'src/mixed.ts',
      lines(
        'function parse(a: string): number;', // 1
        'function parse(a: number): number;', // 2
        'function parse(a: unknown): number {', // 3
        '  return 0;', // 4
        '}', // 5
        'class Helper {', // 6
        '  run() {}', // 7
        '}', // 8
        'export { parse, Helper as Tool };', // 9
        "export { other } from './other';", // 10
        'declare function external(id: number): string;', // 11
        'export default function () {}', // 12
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      parse: ['function', true, 1, 5],
      Helper: ['class', true, 6, 8],
      'Helper.run': ['method', true, 7, 7],
      external: ['function', false, 11, 11],
      default: ['function', true, 12, 12],
    });
    assert.strictEqual(signatures(symbols).parse, 'function parse(a: string): number');
  });

  test('reads JavaScript and JSX', async () => {
    const symbols = await extract(
      'src/app.jsx',
      lines(
        'export default class App {', // 1
        '  state = { open: false };', // 2
        '  #toggle() {}', // 3
        '  static create() {}', // 4
        '}', // 5
        'export function* ids() {}', // 6
        'const Button = ({ label }) => <button>{label}</button>;', // 7
        'export { Button };', // 8
        'module.exports = {};', // 9
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      App: ['class', true, 1, 5],
      'App.state': ['variable', true, 2, 2],
      'App.#toggle': ['method', false, 3, 3],
      'App.create': ['method', true, 4, 4],
      ids: ['function', true, 6, 6],
      Button: ['function', true, 7, 7],
    });
  });

  test('reads TSX components', async () => {
    const symbols = await extract(
      'src/Card.tsx',
      lines(
        'interface Props { title: string }', // 1
        'export const Card = ({ title }: Props) => (', // 2
        '  <div className="card">{title}</div>', // 3
        ');', // 4
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      Props: ['interface', false, 1, 1],
      Card: ['function', true, 2, 4],
    });
  });

  test('keeps what it can read from a file with syntax errors', async () => {
    const symbols = await extract(
      'src/broken.ts',
      lines(
        'export function ok(): void {}', // 1
        'function broken( {', // 2
        'export class Later {}', // 3
      ),
    );
    assert.ok(symbols.some((s) => s.name === 'ok' && s.startLine === 1));
  });

  test('counts lines the same with Windows line endings', async () => {
    const symbols = await extract('a.ts', 'const x = 1;\r\n\r\nexport function f() {\r\n}\r\n');
    assert.deepStrictEqual(outline(symbols), { f: ['function', true, 3, 4] });
  });

  test('keeps signatures on one line, without values, and shortens long ones', async () => {
    const params = Array.from({ length: 30 }, (_, i) => `param${i}: string`).join(',\n  ');
    const symbols = await extract(
      'a.ts',
      lines(
        `export function long(\n  ${params}\n): void {}`,
        "export const API_URL: string = 'https://example.com/secret-token';",
        "export function greet(name = 'Zoë 👋'): string { return name; }",
      ),
    );
    const sig = signatures(symbols);
    assert.ok(sig.long, 'long should have a signature');
    assert.ok(sig.long.length <= MAX_SIGNATURE_LENGTH, `signature is ${sig.long.length} long`);
    assert.ok(sig.long.startsWith('function long( param0: string, param1: string,'));
    assert.ok(sig.long.endsWith('…'));
    assert.strictEqual(sig.API_URL, 'const API_URL: string');
    assert.strictEqual(sig.greet, "function greet(name = 'Zoë 👋'): string");
  });

  test('a 500-line TypeScript file returns every top-level and class-level symbol with correct lines', async () => {
    // 20 blocks of 25 lines: an interface, a type, a constant, a function and a class with members.
    const source: string[] = [];
    const expected: Record<string, [string, boolean, number, number]> = {};
    const at = () => source.length + 1; // line number of the next line pushed
    for (let i = 0; i < 20; i++) {
      expected[`Model${i}`] = ['interface', true, at(), at() + 3];
      source.push(`export interface Model${i} {`, '  id: string;', '  name: string;', '}');
      expected[`Id${i}`] = ['type', false, at(), at()];
      source.push(`type Id${i} = string | number;`);
      expected[`LIMIT_${i}`] = ['variable', true, at(), at()];
      source.push(`export const LIMIT_${i} = ${i};`);
      expected[`build${i}`] = ['function', true, at(), at() + 3];
      source.push(
        `export function build${i}(name: string): Model${i} {`,
        `  const id = 'm${i}';`,
        '  return { id, name };',
        '}',
      );
      expected[`Store${i}`] = ['class', i % 2 === 0, at(), at() + 13];
      expected[`Store${i}.items`] = ['variable', false, at() + 1, at() + 1];
      expected[`Store${i}.add`] = ['method', i % 2 === 0, at() + 3, at() + 6];
      expected[`Store${i}.get`] = ['method', i % 2 === 0, at() + 7, at() + 9];
      expected[`Store${i}.clear`] = ['method', i % 2 === 0, at() + 10, at() + 12];
      source.push(
        `${i % 2 === 0 ? 'export ' : ''}class Store${i} {`,
        `  private items: Model${i}[] = [];`,
        '',
        `  add(item: Model${i}): void {`,
        '    this.items.push(item);',
        '    // keep sorted',
        '  }',
        `  get(id: string): Model${i} | undefined {`,
        '    return this.items.find((item) => item.id === id);',
        '  }',
        '  clear(): void {',
        '    this.items = [];',
        '  }',
        '}',
      );
      source.push(''); // 25 lines per block
    }
    assert.strictEqual(source.length, 500);

    const symbols = await extract('src/big.ts', source.join('\n'));
    assert.strictEqual(symbols.length, Object.keys(expected).length);
    assert.deepStrictEqual(outline(symbols), expected);
  });

  test('extractSymbols reads every supported walked file and counts the rest', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-symbols-'));
    const write = (file: string, text: string) => {
      fs.writeFileSync(path.join(root, file), text);
      const uri = vscode.Uri.file(path.join(root, file));
      return { uri, path: file, size: text.length };
    };
    const files = [
      write('a.ts', 'export function a() {}\nexport class B { c() {} }\n'),
      write('b.js', 'function d() {}\n'),
      write('notes.md', '# Notes\n'),
      write('main.py', 'def main(): pass\n'),
      { uri: vscode.Uri.file(path.join(root, 'gone.ts')), path: 'gone.ts', size: 0 },
    ];

    const seen: number[] = [];
    const result = await extractSymbols(files, extractor, undefined, (done) => seen.push(done));
    assert.deepStrictEqual(
      result.files.map((f) => [f.path, f.language, f.symbols.map((s) => s.name)]),
      [
        ['a.ts', 'typescript', ['a', 'B', 'B.c']],
        ['b.js', 'javascript', ['d']],
      ],
    );
    assert.strictEqual(result.unsupported, 2);
    assert.deepStrictEqual(
      result.failed.map((f) => f.path),
      ['gone.ts'],
    );
    assert.deepStrictEqual(seen, [1, 2, 3]);
    assert.strictEqual(
      describeSymbols(result),
      'Read 4 symbols from 2 files. 2 files have no symbol support yet. 1 file could not be read.',
    );
  });

  test('extractSymbols stops when cancelled', async () => {
    const source = new vscode.CancellationTokenSource();
    source.cancel();
    const file = { uri: vscode.Uri.file('/nowhere/a.ts'), path: 'a.ts', size: 0 };
    const result = await extractSymbols([file], extractor, source.token);
    assert.ok(result.cancelled);
    assert.strictEqual(result.files.length, 0);
    assert.strictEqual(
      describeSymbols(result),
      'Read 0 symbols from 0 files before indexing was cancelled.',
    );
  });
});
