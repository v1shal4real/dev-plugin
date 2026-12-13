import * as vscode from 'vscode';
import { Language, Parser } from 'web-tree-sitter';
import type { Node } from 'web-tree-sitter';
import type { CodeSymbol, IndexedFile, SymbolSource } from '../models';
import { mayHaveDocumentSymbols, readDocumentSymbols } from './documentSymbols';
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

export type { SymbolSource };

/** The symbols read from one file: its entry in the CodeIndex. */
export type FileSymbols = IndexedFile;

export interface ExtractResult {
  /** Every walked file that could be read, in walk order, with or without symbols. */
  files: FileSymbols[];
  /** Files that could not be read at all; they are left out of `files`. */
  failed: { path: string; error: string }[];
  /** Problems that made a file fall back to the next way of reading it. */
  warnings: { path: string; error: string }[];
  /** How many of `files` were taken unchanged from `previous` instead of being read again. */
  reused: number;
  /** True if cancelled; `files` holds what was read until then. */
  cancelled: boolean;
}

export interface ExtractOptions {
  token?: vscode.CancellationToken;
  /** Called after each file. */
  onProgress?: (done: number, total: number) => void;
  /** Ask VS Code's language extensions for files our grammars can't read. Default true. */
  useLanguageServers?: boolean;
  /** How long to wait for a language extension per file. */
  providerTimeoutMs?: number;
  /**
   * The last index's files by path. A file whose content hash still matches is
   * reused as it is (without its commits, which are read fresh) instead of read again.
   */
  previous?: ReadonlyMap<string, IndexedFile>;
}

/** An index entry with its fields always in the same order, so two indexes compare as JSON. */
function entry(
  file: WalkedFile,
  language: string,
  source: SymbolSource,
  symbols: CodeSymbol[],
): FileSymbols {
  return {
    path: file.path,
    language,
    sizeBytes: file.size,
    contentHash: file.contentHash,
    ...(file.lineCount === undefined ? {} : { lineCount: file.lineCount }),
    source,
    symbols,
  };
}

/** A language name for a file kept by path only: its extension, e.g. `md`. */
function pathOnlyLanguage(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : 'plaintext';
}

/**
 * Reads the symbols of every walked file (spec: UC2 step 2): with tree-sitter when we
 * ship a grammar for the language, otherwise with VS Code's document symbol provider
 * (whatever language extensions are installed), otherwise the file is kept by path
 * only. One unreadable file does not stop the rest.
 */
export async function extractSymbols(
  files: readonly WalkedFile[],
  extractor: SymbolExtractor,
  options: ExtractOptions = {},
): Promise<ExtractResult> {
  const { token, onProgress, useLanguageServers = true, providerTimeoutMs, previous } = options;
  const result: ExtractResult = {
    files: [],
    failed: [],
    warnings: [],
    reused: 0,
    cancelled: false,
  };
  const decoder = new TextDecoder();

  for (const [index, file] of files.entries()) {
    if (token?.isCancellationRequested) {
      result.cancelled = true;
      break;
    }
    const cached = previous?.get(file.path);
    if (cached && cached.contentHash === file.contentHash) {
      result.files.push(entry(file, cached.language, cached.source, cached.symbols));
      result.reused++;
    } else {
      const read = await readFile(file);
      if (read) {
        result.files.push(read);
      }
    }
    onProgress?.(index + 1, files.length);
  }
  return result;

  async function readFile(file: WalkedFile): Promise<FileSymbols | undefined> {
    if (extractor.supports(file.path)) {
      let text: string;
      try {
        text = decoder.decode(await vscode.workspace.fs.readFile(file.uri));
      } catch (error) {
        result.failed.push({ path: file.path, error: String(error) });
        return undefined;
      }
      try {
        const symbols = (await extractor.extract(file.path, text)) ?? [];
        const language = symbolLanguage(file.path) ?? pathOnlyLanguage(file.path);
        return entry(file, language, 'tree-sitter', symbols);
      } catch (error) {
        result.warnings.push({ path: file.path, error: String(error) });
      }
    }
    if (useLanguageServers && mayHaveDocumentSymbols(file.path)) {
      try {
        const found = await readDocumentSymbols(file.uri, providerTimeoutMs);
        if (found) {
          return entry(file, found.language, 'vscode', found.symbols);
        }
      } catch (error) {
        result.warnings.push({ path: file.path, error: String(error) });
      }
    }
    return entry(file, pathOnlyLanguage(file.path), 'none', []);
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One line for an extraction, e.g. "Read 310 symbols from 35 files (5 through VS Code).
 * 7 files have no symbols and are kept by path only."
 */
export function describeSymbols(result: ExtractResult): string {
  const withSymbols = result.files.filter((file) => file.source !== 'none');
  const symbols = withSymbols.reduce((sum, file) => sum + file.symbols.length, 0);
  const fromVsCode = withSymbols.filter((file) => file.source === 'vscode').length;

  let text = `Read ${plural(symbols, 'symbol', 'symbols')} from ${plural(withSymbols.length, 'file', 'files')}`;
  if (fromVsCode > 0) {
    text += ` (${fromVsCode} through VS Code)`;
  }
  text += result.cancelled ? ' before indexing was cancelled.' : '.';
  const pathOnly = result.files.length - withSymbols.length;
  if (pathOnly > 0) {
    text += ` ${plural(pathOnly, 'file has', 'files have')} no symbols and ${pathOnly === 1 ? 'is' : 'are'} kept by path only.`;
  }
  if (result.failed.length > 0) {
    text += ` ${plural(result.failed.length, 'file', 'files')} could not be read.`;
  }
  return text;
}
