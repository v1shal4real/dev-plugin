import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { MAX_BOARD_NAME_LENGTH, isWorkBoard } from '../models';
import type { WorkBoard } from '../models';
import { ACTIVE_BOARD_KEY, BOARDS_KEY, tasksKey } from './keys';

/** Trims a board name and collapses runs of spaces: "  Sprint   12 " → "Sprint 12". */
export function cleanBoardName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * Why `name` cannot be used, or undefined if it can. Names are compared ignoring
 * case, so "sprint 12" clashes with "Sprint 12". Pass `exceptId` when renaming,
 * so a board does not clash with itself.
 */
export function boardNameProblem(
  name: string,
  boards: readonly WorkBoard[],
  exceptId?: string,
): string | undefined {
  const cleaned = cleanBoardName(name);
  if (!cleaned) {
    return 'Enter a board name.';
  }
  if (cleaned.length > MAX_BOARD_NAME_LENGTH) {
    return `Keep the name to ${MAX_BOARD_NAME_LENGTH} characters or fewer.`;
  }
  const key = cleaned.toLowerCase();
  if (boards.some((board) => board.id !== exceptId && board.name.toLowerCase() === key)) {
    return `A board named "${cleaned}" already exists.`;
  }
  return undefined;
}

/**
 * Work boards and which one is active, saved in VS Code's storage so they survive
 * reloads. Pass `context.workspaceState` to keep boards per workspace (the default
 * in extension.ts) or `context.globalState` to share them across workspaces.
 */
export class BoardStore implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();

  /** Fires after a board is added, renamed or deleted, or the active board changes. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly storage: vscode.Memento) {}

  /** All boards, oldest first. Entries that are not valid boards are ignored. */
  list(): WorkBoard[] {
    const stored = this.storage.get<unknown>(BOARDS_KEY);
    return Array.isArray(stored) ? stored.filter(isWorkBoard) : [];
  }

  get(id: string): WorkBoard | undefined {
    return this.list().find((board) => board.id === id);
  }

  /**
   * The board imports go into and the sidebar shows. If none was chosen, or the
   * chosen one is gone, it is the newest board. Undefined when there are no boards.
   */
  active(): WorkBoard | undefined {
    const boards = this.list();
    const activeId = this.storage.get<string>(ACTIVE_BOARD_KEY);
    return boards.find((board) => board.id === activeId) ?? boards.at(-1);
  }

  async setActive(id: string): Promise<WorkBoard> {
    const board = this.require(id);
    await this.storage.update(ACTIVE_BOARD_KEY, id);
    this.changeEmitter.fire();
    return board;
  }

  /** Creates an empty board and makes it the active one. Throws if the name cannot be used. */
  async create(name: string, createdBy: string): Promise<WorkBoard> {
    const boards = this.list();
    this.checkName(name, boards);

    const board: WorkBoard = {
      id: randomUUID(),
      name: cleanBoardName(name),
      createdBy,
      createdAt: new Date().toISOString(),
      taskIds: [],
    };
    await this.storage.update(BOARDS_KEY, [...boards, board]);
    await this.storage.update(ACTIVE_BOARD_KEY, board.id);
    this.changeEmitter.fire();
    return board;
  }

  async rename(id: string, name: string): Promise<WorkBoard> {
    this.checkName(name, this.list(), id);
    return this.change(id, { name: cleanBoardName(name) });
  }

  /** Deletes a board and all its tasks. Resolves to false if there was no such board. */
  async delete(id: string): Promise<boolean> {
    const boards = this.list();
    if (!boards.some((board) => board.id === id)) {
      return false;
    }
    await this.storage.update(
      BOARDS_KEY,
      boards.filter((board) => board.id !== id),
    );
    await this.storage.update(tasksKey(id), undefined);
    if (this.storage.get<string>(ACTIVE_BOARD_KEY) === id) {
      await this.storage.update(ACTIVE_BOARD_KEY, undefined);
    }
    this.changeEmitter.fire();
    return true;
  }

  /** Records which tasks the board holds, in order. Called by the task store. */
  async setTaskIds(id: string, taskIds: readonly string[]): Promise<WorkBoard> {
    return this.change(id, { taskIds: [...taskIds] });
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  private checkName(name: string, boards: readonly WorkBoard[], exceptId?: string): void {
    const problem = boardNameProblem(name, boards, exceptId);
    if (problem) {
      throw new Error(problem);
    }
  }

  private require(id: string): WorkBoard {
    const board = this.get(id);
    if (!board) {
      throw new Error(`There is no work board with ID ${id}.`);
    }
    return board;
  }

  private async change(id: string, changes: Partial<Omit<WorkBoard, 'id'>>): Promise<WorkBoard> {
    const updated = { ...this.require(id), ...changes };
    await this.storage.update(
      BOARDS_KEY,
      this.list().map((board) => (board.id === id ? updated : board)),
    );
    this.changeEmitter.fire();
    return updated;
  }
}
