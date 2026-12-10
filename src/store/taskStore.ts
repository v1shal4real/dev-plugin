import * as vscode from 'vscode';
import { isTask, isTaskStatus } from '../models';
import type { Task, TaskChanges } from '../models';
import type { ParsedTask } from '../parser';
import type { BoardStore } from './boardStore';
import { tasksKey } from './keys';
import { fileContentDiffers, newTask, taskIdFor, withFileFields } from './taskRows';

/** What an import did to a board. */
export interface ImportOutcome {
  /** Tasks that were not on the board before. */
  added: number;
  /** Tasks already on the board whose title, outcome, criteria or notes changed. */
  updated: number;
  /** Tasks already on the board that the file left as they were. */
  unchanged: number;
  /** Tasks on the board that are not in the file. They are kept, not deleted. */
  notInFile: number;
}

/**
 * Tasks, stored per work board so each board has its own set. Saved in the same
 * storage as the boards, and kept in step with each board's `taskIds`.
 */
export class TaskStore implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<string>();

  /** Fires with a board's ID after its tasks change. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly storage: vscode.Memento,
    private readonly boards: BoardStore,
  ) {}

  /** The board's tasks in board order. Entries that are not valid tasks are ignored. */
  list(boardId: string): Task[] {
    const stored = this.storage.get<unknown>(tasksKey(boardId));
    return Array.isArray(stored) ? stored.filter(isTask) : [];
  }

  get(boardId: string, taskId: string): Task | undefined {
    return this.list(boardId).find((task) => task.id === taskId);
  }

  /**
   * Adds parsed rows to a board, matching existing tasks by ID. A matched task
   * takes the file's title, outcome, criteria and notes but keeps its status,
   * progress and assignee. Tasks not in the file stay on the board. The file's
   * order comes first, then the remaining tasks.
   */
  async importTasks(boardId: string, rows: readonly ParsedTask[]): Promise<ImportOutcome> {
    this.requireBoard(boardId);
    const existing = new Map(this.list(boardId).map((task) => [task.id, task]));
    const outcome: ImportOutcome = { added: 0, updated: 0, unchanged: 0, notInFile: 0 };

    const taken = new Set<string>();
    const imported: Task[] = [];
    for (const row of rows) {
      const id = taskIdFor(row, taken);
      taken.add(id);

      const before = existing.get(id);
      if (!before) {
        imported.push(newTask(row, boardId, id));
        outcome.added++;
        continue;
      }
      const after = withFileFields(before, row);
      imported.push(after);
      outcome[fileContentDiffers(before, after) ? 'updated' : 'unchanged']++;
    }

    const kept = [...existing.values()].filter((task) => !taken.has(task.id));
    outcome.notInFile = kept.length;
    await this.save(boardId, [...imported, ...kept]);
    return outcome;
  }

  /** Changes a task. Throws if there is no such task or a value is invalid. */
  async update(boardId: string, taskId: string, changes: TaskChanges): Promise<Task> {
    const tasks = this.list(boardId);
    const index = tasks.findIndex((task) => task.id === taskId);
    if (index === -1) {
      throw new Error(`There is no task ${taskId} on this board.`);
    }

    const updated: Task = { ...tasks[index], ...changes };
    if (!updated.title.trim()) {
      throw new Error('A task needs a title.');
    }
    if (!isTaskStatus(updated.status)) {
      throw new Error(`"${String(updated.status)}" is not a task status.`);
    }
    if (!Number.isFinite(updated.progress) || updated.progress < 0 || updated.progress > 100) {
      throw new Error('Progress must be between 0 and 100.');
    }

    tasks[index] = updated;
    await this.save(boardId, tasks);
    return updated;
  }

  /** Removes a task from its board. Resolves to false if there was no such task. */
  async delete(boardId: string, taskId: string): Promise<boolean> {
    const tasks = this.list(boardId);
    const remaining = tasks.filter((task) => task.id !== taskId);
    if (remaining.length === tasks.length) {
      return false;
    }
    await this.save(boardId, remaining);
    return true;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  private requireBoard(boardId: string): void {
    if (!this.boards.get(boardId)) {
      throw new Error(`There is no work board with ID ${boardId}.`);
    }
  }

  private async save(boardId: string, tasks: readonly Task[]): Promise<void> {
    this.requireBoard(boardId);
    await this.storage.update(tasksKey(boardId), tasks);
    await this.boards.setTaskIds(
      boardId,
      tasks.map((task) => task.id),
    );
    this.changeEmitter.fire(boardId);
  }
}
