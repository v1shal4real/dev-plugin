import * as vscode from 'vscode';
import type { CodeSymbol, SymbolKind } from '../models';
import { oneLine } from './symbolHelpers';

/** How long to wait for a language extension's symbols before giving up on a file. */
export const DEFAULT_PROVIDER_TIMEOUT_MS = 5000;

/**
 * Files that hold documents or data rather than code. They go straight to a
 * path-only entry: asking VS Code would start language extensions for nothing
 * useful (Markdown headings, JSON keys, HTML tags).
 */
const PATH_ONLY_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mdx',
  '.rst',
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.json5',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.xml',
  '.svg',
  '.csv',
  '.tsv',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
]);

/** VS Code languages that never have useful symbols. */
const PATH_ONLY_LANGUAGES = new Set(['plaintext', 'ignore', 'log']);

/** Worth asking VS Code for symbols: not a document or data file. */
export function mayHaveDocumentSymbols(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 || !PATH_ONLY_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

const KINDS = new Map<vscode.SymbolKind, SymbolKind>([
  [vscode.SymbolKind.Function, 'function'],
  [vscode.SymbolKind.Class, 'class'],
  [vscode.SymbolKind.Struct, 'class'],
  [vscode.SymbolKind.Method, 'method'],
  [vscode.SymbolKind.Constructor, 'method'],
  [vscode.SymbolKind.Interface, 'interface'],
  [vscode.SymbolKind.Enum, 'type'],
  [vscode.SymbolKind.TypeParameter, 'type'],
  [vscode.SymbolKind.Variable, 'variable'],
  [vscode.SymbolKind.Constant, 'variable'],
  [vscode.SymbolKind.Field, 'variable'],
  [vscode.SymbolKind.Property, 'variable'],
]);

/** Namespaces and modules only wrap other symbols, so their children count as top level. */
const CONTAINERS = new Set([
  vscode.SymbolKind.Module,
  vscode.SymbolKind.Namespace,
  vscode.SymbolKind.Package,
]);

/** Kinds whose children are listed as members (`Parent.child`). */
const HAS_MEMBERS = new Set<SymbolKind>(['class', 'interface']);

/**
 * Whether other files can use a symbol. Go exports names that start with a capital
 * letter. For other languages there is no reliable rule, so everything counts as
 * exported rather than being ranked down by mistake.
 */
function isExported(languageId: string, name: string): boolean {
  if (languageId === 'go') {
    const last = name.slice(name.lastIndexOf('.') + 1);
    return /^\p{Lu}/u.test(last);
  }
  return true;
}

/**
 * The declaration line (the one holding the symbol's name), without its body.
 * Variables get just their name, so values such as keys never reach the index.
 */
function signatureFor(kind: SymbolKind, name: string, declarationLine: string): string {
  if (kind === 'variable') {
    return name;
  }
  const brace = declarationLine.indexOf('{');
  const line = brace === -1 ? declarationLine : declarationLine.slice(0, brace);
  return (
    oneLine(line)
      .replace(/[:=]\s*$/, '')
      .trimEnd() || name
  );
}

type ProviderSymbol = vscode.DocumentSymbol | vscode.SymbolInformation;

function isDocumentSymbol(symbol: ProviderSymbol): symbol is vscode.DocumentSymbol {
  return 'children' in symbol;
}

/**
 * Turns what a symbol provider returned into `CodeSymbol`s, keeping the same level
 * of detail as the tree-sitter extractors: top-level symbols plus the members of
 * classes, structs and interfaces. Providers return either a tree
 * (`DocumentSymbol`) or a flat list (`SymbolInformation`); both are handled.
 *
 * @param lineAt returns the text of a 0-based line, used for signatures.
 */
export function toCodeSymbols(
  provided: readonly ProviderSymbol[],
  languageId: string,
  lineAt: (line: number) => string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];

  const add = (
    name: string,
    kind: SymbolKind,
    range: vscode.Range,
    nameLine: number,
    owner?: CodeSymbol,
  ): CodeSymbol => {
    const fullName = owner ? `${owner.name}.${name}` : name;
    const symbol: CodeSymbol = {
      name: fullName,
      kind,
      exported: (owner?.exported ?? true) && isExported(languageId, name),
      startLine: range.start.line + 1,
      endLine: range.end.line + 1,
      signature: signatureFor(kind, name, lineAt(nameLine)),
    };
    symbols.push(symbol);
    return symbol;
  };

  if (provided.every(isDocumentSymbol)) {
    const visit = (list: readonly vscode.DocumentSymbol[], owner?: CodeSymbol) => {
      for (const item of list) {
        if (!owner && CONTAINERS.has(item.kind)) {
          visit(item.children);
          continue;
        }
        let kind = KINDS.get(item.kind);
        if (owner && kind === 'function') {
          kind = 'method'; // e.g. a function-valued field
        }
        if (!kind) {
          continue; // enum members, events, operators, ...
        }
        const symbol = add(item.name, kind, item.range, item.selectionRange.start.line, owner);
        if (!owner && HAS_MEMBERS.has(kind)) {
          visit(item.children, symbol);
        }
      }
    };
    visit(provided);
    return symbols;
  }

  // A flat list: members name their parent in `containerName`.
  const flat = provided.filter((item): item is vscode.SymbolInformation => !isDocumentSymbol(item));
  const owners = new Map<string, CodeSymbol>();
  for (const item of flat.filter((item) => !item.containerName)) {
    const kind = KINDS.get(item.kind);
    if (kind) {
      const range = item.location.range;
      const symbol = add(item.name, kind, range, range.start.line);
      if (HAS_MEMBERS.has(kind)) {
        owners.set(item.name, symbol);
      }
    }
  }
  for (const item of flat.filter((item) => item.containerName)) {
    const owner = owners.get(item.containerName);
    const kind = KINDS.get(item.kind);
    if (owner && kind) {
      const range = item.location.range;
      add(item.name, kind === 'function' ? 'method' : kind, range, range.start.line, owner);
    }
  }
  return symbols.sort((a, b) => a.startLine - b.startLine);
}

/**
 * Asks VS Code's language extensions for a file's symbols
 * (`vscode.executeDocumentSymbolProvider`). Returns undefined when VS Code doesn't
 * know the language, no extension answers in time, or none returns any symbols.
 */
export async function readDocumentSymbols(
  uri: vscode.Uri,
  timeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
): Promise<{ language: string; symbols: CodeSymbol[] } | undefined> {
  const document = await vscode.workspace.openTextDocument(uri);
  if (PATH_ONLY_LANGUAGES.has(document.languageId)) {
    return undefined;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    const provided = await Promise.race([
      vscode.commands.executeCommand<ProviderSymbol[] | undefined>(
        'vscode.executeDocumentSymbolProvider',
        uri,
      ),
      timeout,
    ]);
    if (!provided || provided.length === 0) {
      return undefined;
    }
    const symbols = toCodeSymbols(provided, document.languageId, (line) =>
      line < document.lineCount ? document.lineAt(line).text : '',
    );
    return symbols.length > 0 ? { language: document.languageId, symbols } : undefined;
  } finally {
    clearTimeout(timer);
  }
}
