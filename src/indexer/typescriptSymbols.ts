import type { Node } from 'web-tree-sitter';
import type { CodeSymbol, SymbolKind } from '../models';

/** Signatures longer than this are cut and end with "…". */
export const MAX_SIGNATURE_LENGTH = 160;

/** A symbol while it is being collected; `exported` is settled at the end. */
interface Found {
  symbol: CodeSymbol;
  /** For a class member, its class. */
  owner?: Found;
  /** False for `private`, `protected` and `#private` members. */
  isPublic: boolean;
}

const FUNCTION_VALUES = new Set([
  'arrow_function',
  'function_expression',
  'function',
  'generator_function',
]);
const CLASS_DECLARATIONS = new Set(['class_declaration', 'abstract_class_declaration']);
const CLASS_EXPRESSIONS = new Set(['class']);
const FUNCTION_DECLARATIONS = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_signature',
]);
const METHODS = new Set(['method_definition', 'method_signature', 'abstract_method_signature']);
const FIELDS = new Set(['public_field_definition', 'field_definition']);

/** Collapses whitespace to single spaces and shortens to `MAX_SIGNATURE_LENGTH`. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_SIGNATURE_LENGTH
    ? `${line.slice(0, MAX_SIGNATURE_LENGTH - 1).trimEnd()}…`
    : line;
}

/**
 * The text of `node` from its first non-decorator token up to (not including) `stop`,
 * or to its end. Used to show a declaration without its body or value.
 */
function head(node: Node, stop?: Node | null): string {
  const start = node.children.find((child) => child.type !== 'decorator') ?? node;
  const end = stop ? stop.startIndex : node.endIndex;
  return node.text.slice(start.startIndex - node.startIndex, end - node.startIndex);
}

/** The text before a trailing `=` value or `;`, e.g. `private count: number`. */
function withoutValue(node: Node): string {
  return head(node, node.childForFieldName('value')).replace(/;\s*$/, '').replace(/=\s*$/, '');
}

function isPrivate(member: Node, name: Node): boolean {
  if (name.type === 'private_property_identifier') {
    return true;
  }
  const modifier = member.children.find((child) => child.type === 'accessibility_modifier');
  return modifier !== undefined && modifier.text !== 'public';
}

/**
 * Pulls the outline out of a TypeScript, TSX or JavaScript syntax tree: top-level
 * functions, classes, interfaces, types, enums and variables, plus each class's
 * methods and fields. Top-level variables are kept only when exported, or when
 * they hold a function. Namespaces, CommonJS `module.exports` and code inside
 * function bodies are not looked at.
 */
export function collectTypeScriptSymbols(root: Node): CodeSymbol[] {
  const found: Found[] = [];
  /** Names exported by `export { a, b }` or `export default a`, applied at the end. */
  const exportedNames = new Set<string>();

  const add = (
    name: string,
    kind: SymbolKind,
    range: Node,
    signature: string,
    exported: boolean,
    owner?: Found,
    isPublic = true,
  ): Found => {
    const entry: Found = {
      symbol: {
        name: owner ? `${owner.symbol.name}.${name}` : name,
        kind,
        exported,
        startLine: range.startPosition.row + 1,
        endLine: range.endPosition.row + 1,
        signature: oneLine(signature),
      },
      owner,
      isPublic,
    };
    found.push(entry);
    return entry;
  };

  function visitClass(node: Node, range: Node, name: string, exported: boolean): void {
    const body = node.childForFieldName('body');
    const owner = add(name, 'class', range, head(node, body), exported);
    for (const member of body?.namedChildren ?? []) {
      const memberName = member.childForFieldName('name') ?? member.childForFieldName('property');
      if (!memberName) {
        continue; // e.g. a static block or an index signature
      }
      const isPublic = !isPrivate(member, memberName);
      if (METHODS.has(member.type)) {
        const signature = head(member, member.childForFieldName('body')).replace(/;\s*$/, '');
        add(memberName.text, 'method', member, signature, false, owner, isPublic);
      } else if (FIELDS.has(member.type)) {
        const value = member.childForFieldName('value');
        if (value && FUNCTION_VALUES.has(value.type)) {
          const signature = head(member, value.childForFieldName('body'));
          add(memberName.text, 'method', member, signature, false, owner, isPublic);
        } else {
          add(memberName.text, 'variable', member, withoutValue(member), false, owner, isPublic);
        }
      }
    }
  }

  function visitVariables(node: Node, range: Node, exported: boolean): void {
    const keyword = node.children[0]?.text ?? 'const'; // const, let or var
    const declarators = node.namedChildren.filter((child) => child.type === 'variable_declarator');
    for (const declarator of declarators) {
      const name = declarator.childForFieldName('name');
      if (name?.type !== 'identifier') {
        continue; // destructuring, e.g. `const { a, b } = x`
      }
      const where = declarators.length === 1 ? range : declarator;
      const value = declarator.childForFieldName('value');
      if (value && FUNCTION_VALUES.has(value.type)) {
        const signature = `${keyword} ${head(declarator, value.childForFieldName('body'))}`;
        add(name.text, 'function', where, signature, exported);
      } else if (exported) {
        add(name.text, 'variable', where, `${keyword} ${withoutValue(declarator)}`, exported);
      }
    }
  }

  /** `node` is the declaration itself; `range` is the statement around it (export, declare). */
  function visitDeclaration(node: Node, range: Node, exported: boolean): void {
    const name = node.childForFieldName('name');
    if (FUNCTION_DECLARATIONS.has(node.type) && name) {
      const signature = head(node, node.childForFieldName('body')).replace(/;\s*$/, '');
      add(name.text, 'function', range, signature, exported);
    } else if (CLASS_DECLARATIONS.has(node.type) && name) {
      visitClass(node, range, name.text, exported);
    } else if (node.type === 'interface_declaration' && name) {
      add(name.text, 'interface', range, head(node, node.childForFieldName('body')), exported);
    } else if (node.type === 'type_alias_declaration' && name) {
      add(name.text, 'type', range, node.text.replace(/;\s*$/, ''), exported);
    } else if (node.type === 'enum_declaration' && name) {
      add(name.text, 'type', range, head(node, node.childForFieldName('body')), exported);
    } else if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
      visitVariables(node, range, exported);
    }
  }

  /** `export default <expression>`: an anonymous function or class, or a name declared elsewhere. */
  function visitDefaultExport(value: Node, range: Node): void {
    const name = value.childForFieldName('name')?.text ?? 'default';
    if (value.type === 'identifier') {
      exportedNames.add(value.text);
    } else if (CLASS_EXPRESSIONS.has(value.type)) {
      visitClass(value, range, name, true);
    } else if (FUNCTION_VALUES.has(value.type)) {
      add(name, 'function', range, head(value, value.childForFieldName('body')), true);
    }
  }

  for (const statement of root.namedChildren) {
    if (statement.type === 'export_statement') {
      const declaration = statement.childForFieldName('declaration');
      const value = statement.childForFieldName('value');
      const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
      if (declaration) {
        visitDeclaration(declaration, statement, true);
      } else if (value) {
        visitDefaultExport(value, statement);
      } else if (clause && !statement.childForFieldName('source')) {
        // `export { a, b as c }`; with `from '...'` it re-exports another file's names.
        for (const specifier of clause.namedChildren) {
          const local = specifier.childForFieldName('name');
          if (local) {
            exportedNames.add(local.text);
          }
        }
      }
    } else if (statement.type === 'ambient_declaration') {
      // `declare function f(): void;`, `declare class C {}`, ...
      const inner = statement.namedChildren[0];
      if (inner) {
        visitDeclaration(inner, statement, false);
      }
    } else {
      visitDeclaration(statement, statement, false);
    }
  }

  for (const entry of found) {
    if (!entry.owner && exportedNames.has(entry.symbol.name)) {
      entry.symbol.exported = true;
    }
  }
  for (const entry of found) {
    if (entry.owner) {
      entry.symbol.exported = entry.owner.symbol.exported && entry.isPublic;
    }
  }
  return mergeOverloads(found.map((entry) => entry.symbol));
}

/**
 * Overloads (`function f(a: string): void; function f(a: any) {}`) parse as several
 * functions in a row with one name. Keep one symbol spanning all of them, with the
 * first signature, so the index has one `f`.
 */
function mergeOverloads(symbols: CodeSymbol[]): CodeSymbol[] {
  const merged: CodeSymbol[] = [];
  for (const symbol of symbols) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.name === symbol.name &&
      previous.kind === symbol.kind &&
      (symbol.kind === 'function' || symbol.kind === 'method')
    ) {
      previous.endLine = symbol.endLine;
      previous.exported ||= symbol.exported;
    } else {
      merged.push(symbol);
    }
  }
  return merged;
}
