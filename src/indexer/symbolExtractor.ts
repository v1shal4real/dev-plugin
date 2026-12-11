import * as vscode from 'vscode';
import { Language, Parser } from 'web-tree-sitter';
import type { Node } from 'web-tree-sitter';
import type { CodeSymbol } from '../models';
import { collectPythonSymbols } from './pythonSymbols';
import { collectTypeScriptSymbols } from './typescriptSymbols';
import type { WalkedFile } from './fileWalker';

/**
 * The tree-sitter grammars we ship, each a `.wasm` file in the grammars folder
 * (`dist/grammars`, copied there by esbuild.js). Add a language by adding a grammar
 * here, its file extensions to `GRAMMAR_BY_EXTENSION`, and its collector.
 */
const GRAMMARS = {
  typescript: {
    file: 'tree-sitter-typescript.wasm',
    language: 'typescript',
    collect: collectTypeScriptSymbols,
  },
  tsx: { file: 'tree-sitter-tsx.wasm', language: 'typescript', collect: collectTypeScriptSymbols },
  javascript: {
    file: 'tree-sitter-javascript.wasm',
    language: 'javascript',
    collect: collectTypeScriptSymbols,
  },
  python: { file: 'tree-sitter-python.wasm', language: 'python', collect: collectPythonSymbols },
} satisfies Record<
  string,
  { file: string; language: string; collect: (root: Node) => CodeSymbol[] }
>;

type GrammarId = keyof typeof GRAMMARS;

const GRAMMAR_BY_EXTENSION: Record<string, GrammarId> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript', // the JavaScript grammar understands JSX
  '.py': 'python',
  '.pyi': 'python', // type stubs
};

/** The tree-sitter runtime itself, shipped next to the grammars. */
const RUNTIME_FILE = 'web-tree-sitter.wasm';

function grammarFor(path: string): GrammarId | undefined {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? undefined : GRAMMAR_BY_EXTENSION[path.slice(dot).toLowerCase()];
}

/** The language a file is indexed as, e.g. `typescript`, or undefined if symbols can't be read from it yet. */
export function symbolLanguage(path: string): string | undefined {
  const grammar = grammarFor(path);
  return grammar && GRAMMARS[grammar].language;
}

/** The runtime can only be started once per process; every extractor shares it. */
let runtime: Promise<void> | undefined;

/**
 * Reads the outline (functions, classes, methods, types, ...) of code files with
 * tree-sitter, entirely on this machine. Grammars are loaded the first time a file
 * of their language is read. Call `dispose` when done to free the parser.
 */
export class SymbolExtractor implements vscode.Disposable {
  private parser: Promise<Parser> | undefined;
  private readonly languages = new Map<GrammarId, Promise<Language>>();

  /** @param grammarsDir the folder holding the `.wasm` files. */
  constructor(private readonly grammarsDir: vscode.Uri) {}

  /** True if `path` is in a language this extractor can read symbols from. */
  supports(path: string): boolean {
    return grammarFor(path) !== undefined;
  }

  /**
   * The symbols in a file's text, in source order, or undefined if the language is
   * not supported. Files with syntax errors still return what could be read.
   */
  async extract(path: string, text: string): Promise<CodeSymbol[] | undefined> {
    const grammar = grammarFor(path);
    if (!grammar) {
      return undefined;
    }
    const [parser, language] = await Promise.all([this.getParser(), this.getLanguage(grammar)]);
    parser.setLanguage(language);
    const tree = parser.parse(text);
    if (!tree) {
      throw new Error(`tree-sitter could not parse ${path}.`);
    }
    try {
      return GRAMMARS[grammar].collect(tree.rootNode);
    } finally {
      tree.delete(); // trees live in WebAssembly memory, not the JS heap
    }
  }

  dispose(): void {
    void this.parser?.then((parser) => parser.delete()).catch(() => undefined);
    this.parser = undefined;
    this.languages.clear();
  }

  private async readGrammarFile(file: string): Promise<Uint8Array> {
    return vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.grammarsDir, file));
  }

  private getParser(): Promise<Parser> {
    if (!runtime) {
      runtime = this.readGrammarFile(RUNTIME_FILE).then((wasmBinary) =>
        Parser.init({ wasmBinary }),
      );
      runtime.catch(() => (runtime = undefined)); // let a later call try again
    }
    this.parser ??= runtime.then(() => new Parser());
    return this.parser;
  }

  private getLanguage(grammar: GrammarId): Promise<Language> {
    let language = this.languages.get(grammar);
    if (!language) {
      language = this.getParser()
        .then(() => this.readGrammarFile(GRAMMARS[grammar].file))
        .then((bytes) => Language.load(bytes));
      language.catch(() => this.languages.delete(grammar));
      this.languages.set(grammar, language);
    }
    return language;
  }
}

/** The symbols read from one file. */
export interface FileSymbols {
  path: string;
  language: string;
  symbols: CodeSymbol[];
}

export interface ExtractResult {
  /** Files in a supported language, in walk order. */
  files: FileSymbols[];
  /** Files in a language with no symbol support yet; they are kept by path only. */
  unsupported: number;
  /** Supported files that could not be read or parsed, with the reason. */
  failed: { path: string; error: string }[];
  /** True if cancelled; `files` holds what was read until then. */
  cancelled: boolean;
}

/**
 * Reads the symbols of every walked file the extractor supports (spec: UC2 step 2).
 * One unreadable file does not stop the rest. `onProgress` is called after each file.
 */
export async function extractSymbols(
  files: readonly WalkedFile[],
  extractor: SymbolExtractor,
  token?: vscode.CancellationToken,
  onProgress?: (done: number, total: number) => void,
): Promise<ExtractResult> {
  const result: ExtractResult = { files: [], unsupported: 0, failed: [], cancelled: false };
  const supported = files.filter((file) => extractor.supports(file.path));
  result.unsupported = files.length - supported.length;

  const decoder = new TextDecoder();
  for (const [index, file] of supported.entries()) {
    if (token?.isCancellationRequested) {
      result.cancelled = true;
      break;
    }
    try {
      const text = decoder.decode(await vscode.workspace.fs.readFile(file.uri));
      const symbols = (await extractor.extract(file.path, text)) ?? [];
      result.files.push({ path: file.path, language: symbolLanguage(file.path) ?? '', symbols });
    } catch (error) {
      result.failed.push({ path: file.path, error: String(error) });
    }
    onProgress?.(index + 1, supported.length);
  }
  return result;
}

/** One line for an extraction, e.g. "Read 310 symbols from 35 files. 7 files have no symbol support yet." */
export function describeSymbols(result: ExtractResult): string {
  const symbols = result.files.reduce((sum, file) => sum + file.symbols.length, 0);
  const read = result.files.length;
  let text = `Read ${symbols} ${symbols === 1 ? 'symbol' : 'symbols'} from ${read} ${read === 1 ? 'file' : 'files'}`;
  text += result.cancelled ? ' before indexing was cancelled.' : '.';
  if (result.unsupported > 0) {
    const n = result.unsupported;
    text += ` ${n} ${n === 1 ? 'file has' : 'files have'} no symbol support yet.`;
  }
  if (result.failed.length > 0) {
    const n = result.failed.length;
    text += ` ${n} ${n === 1 ? 'file' : 'files'} could not be read.`;
  }
  return text;
}
