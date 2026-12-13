import * as vscode from 'vscode';
import type { TaskMapping } from '../models';
import { mappingsKey } from './keys';

/**
 * What mapping found for each task (spec: Appendix A, `TaskMapping`), kept per
 * work board in the same storage as the tasks. A new mapping replaces the
 * task's old one.
 */
export class MappingStore implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<string>();

  /** Fires with a board's ID after its mappings change. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly storage: vscode.Memento) {}

  /** Every saved mapping on the board, by task ID. */
  all(boardId: string): Record<string, TaskMapping> {
    const stored = this.storage.get<unknown>(mappingsKey(boardId));
    return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
      ? (stored as Record<string, TaskMapping>)
      : {};
  }

  get(boardId: string, taskId: string): TaskMapping | undefined {
    return this.all(boardId)[taskId];
  }

  /** Saves mappings, replacing any the tasks had before. */
  async save(boardId: string, mappings: readonly TaskMapping[]): Promise<void> {
    if (mappings.length === 0) {
      return;
    }
    const all = this.all(boardId);
    for (const mapping of mappings) {
      all[mapping.taskId] = mapping;
    }
    await this.storage.update(mappingsKey(boardId), all);
    this.changeEmitter.fire(boardId);
  }

  /** Forgets a task's mapping. Resolves to false if it had none. */
  async delete(boardId: string, taskId: string): Promise<boolean> {
    const all = this.all(boardId);
    if (!(taskId in all)) {
      return false;
    }
    delete all[taskId];
    await this.storage.update(mappingsKey(boardId), all);
    this.changeEmitter.fire(boardId);
    return true;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
