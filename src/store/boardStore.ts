import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { MAX_BOARD_NAME_LENGTH, isWorkBoard } from '../models';
import type { WorkBoard } from '../models';

const BOARDS_KEY = 'taskMapper.boards';

/** Trims a board name and collapses runs of spaces: "  Sprint   12 " → "Sprint 12". */
export function cleanBoardName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * Why `name` cannot be used for a new board, or undefined if it can.
 * Names are compared ignoring case, so "sprint 12" clashes with "Sprint 12".
 */
export function boardNameProblem(name: string, boards: readonly WorkBoard[]): string | undefined {
  const cleaned = cleanBoardName(name);
  if (!cleaned) {
    return 'Enter a board name.';
  }
  if (cleaned.length > MAX_BOARD_NAME_LENGTH) {
    return `Keep the name to ${MAX_BOARD_NAME_LENGTH} characters or fewer.`;
  }
  const key = cleaned.toLowerCase();
  if (boards.some((board) => board.name.toLowerCase() === key)) {
    return `A board named "${cleaned}" already exists.`;
  }
  return undefined;
}

/**
 * Work boards, saved in VS Code's storage so they survive reloads.
 * Pass `context.workspaceState` to keep boards per workspace (the default in
 * extension.ts) or `context.globalState` to share them across workspaces.
 */
export class BoardStore implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();

  /** Fires after a board is added or changed. */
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

  /** Creates an empty board. Throws if the name is empty, too long or already used. */
  async create(name: string, createdBy: string): Promise<WorkBoard> {
    const boards = this.list();
    const problem = boardNameProblem(name, boards);
    if (problem) {
      throw new Error(problem);
    }

    const board: WorkBoard = {
      id: randomUUID(),
      name: cleanBoardName(name),
      createdBy,
      createdAt: new Date().toISOString(),
      taskIds: [],
    };
    await this.storage.update(BOARDS_KEY, [...boards, board]);
    this.changeEmitter.fire();
    return board;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
