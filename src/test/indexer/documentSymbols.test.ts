import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  SymbolExtractor,
  describeSymbols,
  extractSymbols,
  mayHaveDocumentSymbols,
  toCodeSymbols,
} from '../../indexer';
import { grammarsDir, lines, outline, signatures } from '../helpers/symbols';

const { SymbolKind } = vscode;

const range = (start: number, end: number) => new vscode.Range(start - 1, 0, end - 1, 0);

/** A DocumentSymbol on 1-based lines `start`..`end`, with its name on `start`. */
function symbol(
  name: string,
  kind: vscode.SymbolKind,
  start: number,
  end: number,
  children: vscode.DocumentSymbol[] = [],
): vscode.DocumentSymbol {
  const item = new vscode.DocumentSymbol(name, '', kind, range(start, end), range(start, start));
  item.children = children;
  return item;
}

const GO_SOURCE = lines(
  'package store', // 1
  '', // 2
  'const MaxSize = 100', // 3
  '', // 4
  'var apiKey = "sk-live-123"', // 5
  '', // 6
  'type Repo struct {', // 7
  '\tdb    *sql.DB', // 8
  '\tCache map[string]Item', // 9
  '}', // 10
  '', // 11
  'func NewRepo(db *sql.DB) *Repo {', // 12
  '\treturn &Repo{db: db}', // 13
  '}', // 14
  '', // 15
  'func (r *Repo) Save(ctx context.Context, item Item) error {', // 16
  '\treturn nil', // 17
  '}', // 18
  '', // 19
  'type Store interface {', // 20
  '\tGet(id string) (Item, error)', // 21
  '}', // 22
  '', // 23
  'func helper() {}', // 24
);

/** What gopls returns for GO_SOURCE. */
const GO_SYMBOLS = [
  symbol('MaxSize', SymbolKind.Constant, 3, 3),
  symbol('apiKey', SymbolKind.Variable, 5, 5),
  symbol('Repo', SymbolKind.Struct, 7, 10, [
    symbol('db', SymbolKind.Field, 8, 8),
    symbol('Cache', SymbolKind.Field, 9, 9),
  ]),
  symbol('NewRepo', SymbolKind.Function, 12, 14),
  symbol('(*Repo).Save', SymbolKind.Method, 16, 18),
  symbol('Store', SymbolKind.Interface, 20, 22, [symbol('Get', SymbolKind.Method, 21, 21)]),
  symbol('helper', SymbolKind.Function, 24, 24),
];

suite('Symbol extractor: VS Code fallback', () => {
  let extractor: SymbolExtractor;
  let root: string;
  const providers: vscode.Disposable[] = [];

  suiteSetup(() => {
    extractor = new SymbolExtractor(grammarsDir());
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mapper-fallback-'));
    // Stand-ins for language extensions, each answering for one file name.
    providers.push(
      vscode.languages.registerDocumentSymbolProvider(
        { pattern: '**/repo.go' },
        { provideDocumentSymbols: () => GO_SYMBOLS },
      ),
      vscode.languages.registerDocumentSymbolProvider(
        { pattern: '**/slow.go' },
        { provideDocumentSymbols: () => new Promise<vscode.DocumentSymbol[]>(() => undefined) },
      ),
      vscode.languages.registerDocumentSymbolProvider(
        { pattern: '**/broken.go' },
        {
          provideDocumentSymbols: () => {
            throw new Error('language server crashed');
          },
        },
      ),
    );
  });
  suiteTeardown(() => {
    providers.forEach((provider) => provider.dispose());
    extractor.dispose();
  });

  const walked = (file: string, text: string) => {
    fs.writeFileSync(path.join(root, file), text);
    return {
      uri: vscode.Uri.file(path.join(root, file)),
      path: file,
      size: text.length,
      contentHash: '',
    };
  };

  test('a Go file returns symbols via the VS Code provider', async () => {
    const result = await extractSymbols([walked('repo.go', GO_SOURCE)], extractor);
    assert.strictEqual(result.files.length, 1);
    const [file] = result.files;
    assert.strictEqual(file.source, 'vscode');
    assert.strictEqual(file.language, 'go');
    assert.deepStrictEqual(outline(file.symbols), {
      MaxSize: ['variable', true, 3, 3],
      apiKey: ['variable', false, 5, 5],
      Repo: ['class', true, 7, 10],
      'Repo.db': ['variable', false, 8, 8],
      'Repo.Cache': ['variable', true, 9, 9],
      NewRepo: ['function', true, 12, 14],
      '(*Repo).Save': ['method', true, 16, 18],
      Store: ['interface', true, 20, 22],
      'Store.Get': ['method', true, 21, 21],
      helper: ['function', false, 24, 24],
    });
    assert.deepStrictEqual(signatures(file.symbols), {
      MaxSize: 'MaxSize',
      apiKey: 'apiKey', // never the value
      Repo: 'type Repo struct',
      'Repo.db': 'db',
      'Repo.Cache': 'Cache',
      NewRepo: 'func NewRepo(db *sql.DB) *Repo',
      '(*Repo).Save': 'func (r *Repo) Save(ctx context.Context, item Item) error',
      Store: 'type Store interface',
      'Store.Get': 'Get(id string) (Item, error)',
      helper: 'func helper()',
    });
    assert.strictEqual(describeSymbols(result), 'Read 10 symbols from 1 file (1 through VS Code).');
  });

  test('an unsupported file returns a path-only entry', async () => {
    const result = await extractSymbols(
      [
        walked('README.md', '# Store\n'),
        walked('data.xyz', 'not code\n'),
        walked('Makefile', 'all:\n\techo hi\n'),
        walked('other.go', 'package other\n'), // Go, but no provider answers for it
      ],
      extractor,
    );
    assert.deepStrictEqual(
      result.files.map((f) => [f.path, f.language, f.source, f.symbols.length]),
      [
        ['README.md', 'md', 'none', 0],
        ['data.xyz', 'xyz', 'none', 0],
        ['Makefile', 'plaintext', 'none', 0],
        ['other.go', 'go', 'none', 0],
      ],
    );
    assert.strictEqual(
      describeSymbols(result),
      'Read 0 symbols from 0 files. 4 files have no symbols and are kept by path only.',
    );
  });

  test('a provider that hangs or fails leaves a path-only entry', async () => {
    const started = Date.now();
    const result = await extractSymbols(
      [walked('slow.go', 'package slow\n'), walked('broken.go', 'package broken\n')],
      extractor,
      { providerTimeoutMs: 200 },
    );
    assert.ok(Date.now() - started < 3000, 'should give up after the timeout');
    assert.deepStrictEqual(
      result.files.map((f) => [f.path, f.source]),
      [
        ['slow.go', 'none'],
        ['broken.go', 'none'],
      ],
    );
  });

  test('can be switched off', async () => {
    const result = await extractSymbols([walked('repo.go', GO_SOURCE)], extractor, {
      useLanguageServers: false,
    });
    assert.deepStrictEqual(
      result.files.map((f) => [f.path, f.source]),
      [['repo.go', 'none']],
    );
  });

  test('only code files are worth asking VS Code about', () => {
    for (const file of ['main.go', 'src/App.java', 'lib.rs', 'Makefile', 'Dockerfile']) {
      assert.ok(mayHaveDocumentSymbols(file), file);
    }
    for (const file of ['README.md', 'config.yaml', 'package.json', 'index.html', 'a/b.CSS']) {
      assert.ok(!mayHaveDocumentSymbols(file), file);
    }
  });

  test('namespaces are see-through and local symbols are left out', () => {
    const text = lines(
      'namespace Shop', // 1
      '{', // 2
      '    public class Cart', // 3
      '    {', // 4
      '        public void Add(Item item)', // 5
      '        {', // 6
      '            var count = 1;', // 7
      '        }', // 8
      '    }', // 9
      '    public enum Size { Small, Large }', // 10
      '}', // 11
    ).split('\n');
    const symbols = toCodeSymbols(
      [
        symbol('Shop', SymbolKind.Namespace, 1, 11, [
          symbol('Cart', SymbolKind.Class, 3, 9, [
            symbol('Add', SymbolKind.Method, 5, 8, [symbol('count', SymbolKind.Variable, 7, 7)]),
          ]),
          symbol('Size', SymbolKind.Enum, 10, 10, [symbol('Small', SymbolKind.EnumMember, 10, 10)]),
        ]),
      ],
      'csharp',
      (line) => text[line] ?? '',
    );
    assert.deepStrictEqual(outline(symbols), {
      Cart: ['class', true, 3, 9],
      'Cart.Add': ['method', true, 5, 8],
      Size: ['type', true, 10, 10],
    });
    assert.deepStrictEqual(signatures(symbols), {
      Cart: 'public class Cart',
      'Cart.Add': 'public void Add(Item item)',
      Size: 'public enum Size',
    });
  });

  test('reads flat symbol lists that name their container', () => {
    const uri = vscode.Uri.file('/repo/Cart.java');
    const info = (
      name: string,
      kind: vscode.SymbolKind,
      start: number,
      end: number,
      container = '',
    ) =>
      new vscode.SymbolInformation(
        name,
        kind,
        container,
        new vscode.Location(uri, range(start, end)),
      );
    const text = lines(
      'public class Cart {', // 1
      '  private int total;', // 2
      '  public void add(Item item) {', // 3
      '    int local = 1;', // 4
      '  }', // 5
      '}', // 6
    ).split('\n');
    const symbols = toCodeSymbols(
      [
        info('add', SymbolKind.Method, 3, 5, 'Cart'),
        info('Cart', SymbolKind.Class, 1, 6),
        info('total', SymbolKind.Field, 2, 2, 'Cart'),
        info('local', SymbolKind.Variable, 4, 4, 'add'),
      ],
      'java',
      (line) => text[line] ?? '',
    );
    assert.deepStrictEqual(outline(symbols), {
      Cart: ['class', true, 1, 6],
      'Cart.total': ['variable', true, 2, 2],
      'Cart.add': ['method', true, 3, 5],
    });
  });
});
