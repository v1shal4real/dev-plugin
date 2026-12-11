import type { Node } from 'web-tree-sitter';
import type { CodeSymbol, SymbolKind } from '../models';
import { head, mergeOverloads, oneLine } from './symbolHelpers';

/** A symbol while it is being collected; `exported` is settled at the end. */
interface Found {
  symbol: CodeSymbol;
  /** The name without the `Class.` prefix, used for the export rules. */
  shortName: string;
  /** For a class member, its class. */
  owner?: Found;
}

/** `__init__`, `__all__`, `__version__` and the like. */
const isDunder = (name: string) => name.length > 4 && name.startsWith('__') && name.endsWith('__');

/** Python's convention: a leading underscore means private, but dunder methods are public. */
const isPublicName = (name: string) => !name.startsWith('_') || isDunder(name);

/** `def f(...) -> T` or `class C(Base)`: the header without its trailing `:` or the body. */
function header(node: Node): string {
  const colon = node.children.find((child) => child.type === ':');
  return head(node, colon ?? node.childForFieldName('body'));
}

/** The names a `__all__ = [...]` (or `+=`) assignment lists. */
function namesIn(list: Node | null): string[] {
  if (!list || (list.type !== 'list' && list.type !== 'tuple')) {
    return [];
  }
  return list.namedChildren
    .filter((item) => item.type === 'string')
    .map((item) => item.namedChildren.find((part) => part.type === 'string_content')?.text ?? '')
    .filter((name) => name !== '');
}

/**
 * Pulls the outline out of a Python syntax tree: module-level functions, classes,
 * variables and `type` aliases, plus each class's methods, nested classes and class
 * attributes. Decorators are part of a symbol's line range but not its signature.
 *
 * Python has no export keyword, so a symbol counts as exported when the module's
 * `__all__` lists it, or, with no `__all__`, when its name has no leading underscore.
 * Dunder variables (`__all__`, `__version__`) are left out, as is code inside
 * functions and under top-level `if` or `try` blocks.
 */
export function collectPythonSymbols(root: Node): CodeSymbol[] {
  const found: Found[] = [];
  let allNames: Set<string> | undefined;

  const add = (
    name: string,
    kind: SymbolKind,
    range: Node,
    signature: string,
    owner?: Found,
  ): Found => {
    const entry: Found = {
      symbol: {
        name: owner ? `${owner.symbol.name}.${name}` : name,
        kind,
        exported: false,
        startLine: range.startPosition.row + 1,
        endLine: range.endPosition.row + 1,
        signature: oneLine(signature),
      },
      shortName: name,
      owner,
    };
    found.push(entry);
    return entry;
  };

  /** `x = 1`, `x: int = 1`, `a, b = 1, 2` or `f = lambda x: x`, at module or class level. */
  function visitAssignment(statement: Node, owner?: Found): void {
    const assignment = statement.namedChildren[0];
    if (assignment?.type === 'augmented_assignment') {
      if (!owner && assignment.childForFieldName('left')?.text === '__all__') {
        allNames ??= new Set();
        namesIn(assignment.childForFieldName('right')).forEach((name) => allNames?.add(name));
      }
      return;
    }
    if (assignment?.type !== 'assignment') {
      return; // a docstring, a call, ...
    }
    const left = assignment.childForFieldName('left');
    const type = assignment.childForFieldName('type');
    const right = assignment.childForFieldName('right');
    if (!left) {
      return;
    }
    if (!owner && left.text === '__all__') {
      allNames = new Set(namesIn(right));
      return;
    }

    const names =
      left.type === 'identifier'
        ? [left]
        : left.type === 'pattern_list' || left.type === 'tuple_pattern'
          ? left.namedChildren.filter((child) => child.type === 'identifier')
          : []; // e.g. `obj.attr = 1` or `items[0] = 1`
    for (const name of names) {
      if (isDunder(name.text)) {
        continue;
      }
      if (names.length === 1 && right?.type === 'lambda') {
        const signature = head(assignment, right.childForFieldName('body')).replace(/:\s*$/, '');
        add(name.text, owner ? 'method' : 'function', statement, signature, owner);
      } else {
        const signature = type && names.length === 1 ? `${name.text}: ${type.text}` : name.text;
        add(name.text, 'variable', statement, signature, owner);
      }
    }
  }

  function visitClass(node: Node, range: Node, owner?: Found): void {
    const name = node.childForFieldName('name');
    if (!name) {
      return;
    }
    const entry = add(name.text, 'class', range, header(node), owner);
    if (owner) {
      return; // a nested class is listed, but not its members
    }
    for (const member of node.childForFieldName('body')?.namedChildren ?? []) {
      visitStatement(member, entry);
    }
  }

  /** A statement at module level, or in a class body when `owner` is the class. */
  function visitStatement(statement: Node, owner?: Found): void {
    const definition =
      statement.type === 'decorated_definition'
        ? statement.childForFieldName('definition')
        : statement;
    if (definition?.type === 'function_definition') {
      const name = definition.childForFieldName('name');
      if (name) {
        add(name.text, owner ? 'method' : 'function', statement, header(definition), owner);
      }
    } else if (definition?.type === 'class_definition') {
      visitClass(definition, statement, owner);
    } else if (statement.type === 'expression_statement') {
      visitAssignment(statement, owner);
    } else if (statement.type === 'type_alias_statement' && !owner) {
      const name = statement.childForFieldName('left');
      if (name) {
        add(name.text, 'type', statement, statement.text);
      }
    }
  }

  for (const statement of root.namedChildren) {
    visitStatement(statement);
  }

  const isExported = (name: string) => (allNames ? allNames.has(name) : isPublicName(name));
  for (const entry of found) {
    entry.symbol.exported = entry.owner
      ? entry.owner.symbol.exported && isPublicName(entry.shortName)
      : isExported(entry.shortName);
  }
  return mergeOverloads(found.map((entry) => entry.symbol));
}
