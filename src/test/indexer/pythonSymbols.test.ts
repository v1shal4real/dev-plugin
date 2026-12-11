import * as assert from 'assert';
import { SymbolExtractor } from '../../indexer';
import { grammarsDir, lines, outline, signatures } from '../helpers/symbols';

suite('Symbol extractor: Python', () => {
  let extractor: SymbolExtractor;

  suiteSetup(() => {
    extractor = new SymbolExtractor(grammarsDir());
  });
  suiteTeardown(() => extractor.dispose());

  const extract = async (text: string, file = 'app/service.py') => {
    const symbols = await extractor.extract(file, text);
    assert.ok(symbols, `${file} should be supported`);
    return symbols;
  };

  test('a file with classes and functions returns symbols with correct ranges', async () => {
    const symbols = await extract(
      lines(
        '"""User service."""', // 1
        'import os', // 2
        'from typing import overload', // 3
        '', // 4
        'MAX_USERS: int = 100', // 5
        'TOKEN = os.environ["TOKEN"]', // 6
        '_cache = {}', // 7
        '__version__ = "1.0"', // 8
        '', // 9
        '', // 10
        '@dataclass', // 11
        'class User(Base, metaclass=Meta):', // 12
        '    """A user."""', // 13
        '    count: int = 0', // 14
        '    _secret = "x"', // 15
        '', // 16
        '    def __init__(self, name: str) -> None:', // 17
        '        self.name = name', // 18
        '', // 19
        '    @property', // 20
        '    def display(self) -> str:', // 21
        '        return self.name.title()', // 22
        '', // 23
        '    async def _load(self):', // 24
        '        pass', // 25
        '', // 26
        '    class Meta:', // 27
        '        table = "users"', // 28
        '', // 29
        '', // 30
        'async def fetch_user(user_id: int, *, retries: int = 3) -> User:', // 31
        '    """Fetch one user."""', // 32
        '    def inner():', // 33
        '        pass', // 34
        '    return User(str(user_id))', // 35
        '', // 36
        '', // 37
        'def _helper(): pass', // 38
        'shout = lambda text: text.upper()', // 39
        'type UserId = int | str', // 40
        '', // 41
        'if __name__ == "__main__":', // 42
        '    def main(): pass', // 43
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      MAX_USERS: ['variable', true, 5, 5],
      TOKEN: ['variable', true, 6, 6],
      _cache: ['variable', false, 7, 7],
      User: ['class', true, 11, 28],
      'User.count': ['variable', true, 14, 14],
      'User._secret': ['variable', false, 15, 15],
      'User.__init__': ['method', true, 17, 18],
      'User.display': ['method', true, 20, 22],
      'User._load': ['method', false, 24, 25],
      'User.Meta': ['class', true, 27, 28],
      fetch_user: ['function', true, 31, 35],
      _helper: ['function', false, 38, 38],
      shout: ['function', true, 39, 39],
      UserId: ['type', true, 40, 40],
    });
    assert.deepStrictEqual(signatures(symbols), {
      MAX_USERS: 'MAX_USERS: int',
      TOKEN: 'TOKEN',
      _cache: '_cache',
      User: 'class User(Base, metaclass=Meta)',
      'User.count': 'count: int',
      'User._secret': '_secret',
      'User.__init__': 'def __init__(self, name: str) -> None',
      'User.display': 'def display(self) -> str',
      'User._load': 'async def _load(self)',
      'User.Meta': 'class Meta',
      fetch_user: 'async def fetch_user(user_id: int, *, retries: int = 3) -> User',
      _helper: 'def _helper()',
      shout: 'shout = lambda text',
      UserId: 'type UserId = int | str',
    });
  });

  test('__all__ decides what is exported', async () => {
    const symbols = await extract(
      lines(
        '__all__ = ["public_api", "Client"]', // 1
        '__all__ += ("_also",)', // 2
        'def public_api(): pass', // 3
        'def not_listed(): pass', // 4
        'def _also(): pass', // 5
        'class Client:', // 6
        '    def send(self): pass', // 7
        'class Hidden:', // 8
        '    def send(self): pass', // 9
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      public_api: ['function', true, 3, 3],
      not_listed: ['function', false, 4, 4],
      _also: ['function', true, 5, 5],
      Client: ['class', true, 6, 7],
      'Client.send': ['method', true, 7, 7],
      Hidden: ['class', false, 8, 9],
      'Hidden.send': ['method', false, 9, 9],
    });
  });

  test('overloads and property setters become one symbol', async () => {
    const symbols = await extract(
      lines(
        '@overload', // 1
        'def parse(x: int) -> int: ...', // 2
        '@overload', // 3
        'def parse(x: str) -> str: ...', // 4
        'def parse(x):', // 5
        '    return x', // 6
        'class Box:', // 7
        '    @property', // 8
        '    def size(self) -> int: return 1', // 9
        '    @size.setter', // 10
        '    def size(self, value: int) -> None: pass', // 11
      ),
    );
    assert.deepStrictEqual(outline(symbols), {
      parse: ['function', true, 1, 6],
      Box: ['class', true, 7, 11],
      'Box.size': ['method', true, 8, 11],
    });
    assert.strictEqual(signatures(symbols).parse, 'def parse(x: int) -> int');
  });

  test('keeps headers on one line and leaves out comments and values', async () => {
    const symbols = await extract(
      lines(
        'def connect(  # open a connection', // 1
        '    host: str,', // 2
        '    port: int = 5432,', // 3
        '):  # returns nothing', // 4
        '    pass', // 5
        'a, b = 1, 2', // 6
        'API_KEY: str = "sk-live-123"', // 7
        'obj.attr = 3', // 8
      ),
    );
    assert.deepStrictEqual(signatures(symbols), {
      connect: 'def connect( # open a connection host: str, port: int = 5432, )',
      a: 'a',
      b: 'b',
      API_KEY: 'API_KEY: str',
    });
    assert.deepStrictEqual(outline(symbols).a, ['variable', true, 6, 6]);
  });

  test('reads .pyi stubs and files with syntax errors', async () => {
    const stub = await extract('def get(key: str) -> bytes: ...\n', 'lib/cache.pyi');
    assert.deepStrictEqual(outline(stub), { get: ['function', true, 1, 1] });

    const broken = await extract(
      lines('def ok():', '    pass', 'def broken(:', 'class Later: pass'),
    );
    assert.ok(broken.some((s) => s.name === 'ok' && s.startLine === 1 && s.endLine === 2));
  });

  test('counts lines the same with Windows line endings', async () => {
    const symbols = await extract(
      'import os\r\n\r\nclass A:\r\n    def b(self):\r\n        pass\r\n',
    );
    assert.deepStrictEqual(outline(symbols), {
      A: ['class', true, 3, 5],
      'A.b': ['method', true, 4, 5],
    });
  });
});
