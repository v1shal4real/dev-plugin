import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import { uriForIndexedPath } from '../mapper';
import type { Target, Task } from '../models';
import type { BoardStore, MappingStore, TaskStore } from '../store';
import type { ChunkNavigator, OpenTargetArgs } from '../views';
import { describeChunk, fitChunk } from '../views';
import { showQuickPick } from './quickPick';
import type { PickOne } from './quickPick';

export interface OpenTargetServices {
  boards: BoardStore;
  tasks: TaskStore;
  mappings: MappingStore;
  chunkNavigator: ChunkNavigator;
}

/** Shows a warning with buttons and resolves to the one clicked. Tests pass their own. */
export type Warn = (message: string, ...actions: string[]) => Thenable<string | undefined>;

export interface OpenTargetOptions {
  pick?: PickOne;
  warn?: Warn;
  /** The workspace folders paths are resolved against. */
  folders?: readonly vscode.WorkspaceFolder[];
}

const MAP_AGAIN = 'Map Again';

const showWarning: Warn = (message, ...actions) =>
  vscode.window.showWarningMessage(message, ...actions);

interface TargetItem extends vscode.QuickPickItem {
  args: OpenTargetArgs;
}

/** "src/auth/login.ts › handleLogin", or just the path. */
export function describePlace(target: Target): string {
  return target.symbol ? `${target.path} › ${target.symbol}` : target.path;
}

/**
 * Opens a task's target in the editor (spec: UC4). The first chunk (or the
 * one asked for) is highlighted, the cursor goes to its first line and it is
 * scrolled to the middle; with several chunks, the status bar shows "1 of N"
 * with Previous and Next. Lines past the end of the file are moved to the
 * nearest lines, and a missing file is reported with a Map Again button,
 * never an error. With no arguments (from the Command Palette) it asks which
 * target on the active board. Resolves to true if the file opened.
 */
export async function openTarget(
  services: OpenTargetServices,
  args?: OpenTargetArgs,
  options: OpenTargetOptions = {},
): Promise<boolean> {
  const warn = options.warn ?? showWarning;
  const chosen = args ?? (await chooseTarget(services, options.pick ?? showQuickPick));
  if (!chosen) {
    return false;
  }

  const task = services.tasks.get(chosen.boardId, chosen.taskId);
  const target = services.mappings.get(chosen.boardId, chosen.taskId)?.targets[chosen.targetIndex];
  if (!task || !target) {
    void warn('That target is no longer there. Map the task again to find its code.');
    return false;
  }

  const folders = options.folders ?? vscode.workspace.workspaceFolders ?? [];
  const uri = uriForIndexedPath(target.path, folders);
  let document: vscode.TextDocument | undefined;
  try {
    // An open file comes from the editor, unsaved changes included.
    document = uri && (await vscode.workspace.openTextDocument(uri));
  } catch {
    document = undefined;
  }
  if (!document) {
    getLogger().warn(`Open Target: ${target.path} (task ${task.id}) no longer exists.`);
    offerMapAgain(
      task,
      warn(
        `Target no longer exists: ${target.path}. The file may have been moved or deleted.`,
        MAP_AGAIN,
      ),
    );
    return false;
  }

  const editor = await vscode.window.showTextDocument(document, { preview: false });
  const chunks = target.chunks.map((chunk) => fitChunk(chunk, document.lineCount));
  const label = { taskTitle: task.title, place: describePlace(target) };
  services.chunkNavigator.start(editor, chunks, chosen.chunkIndex ?? 0, label);
  if (chunks.length === 0) {
    // The whole file is the target: open it at the top.
    const top = new vscode.Position(0, 0);
    editor.selection = new vscode.Selection(top, top);
    editor.revealRange(new vscode.Range(top, top), vscode.TextEditorRevealType.AtTop);
  }

  const clamped = target.chunks.filter((_, i) => chunks[i].clamped);
  if (clamped.length > 0) {
    const ranges = clamped.map(describeChunk).join(', ');
    getLogger().warn(
      `Open Target: ${target.path} has ${document.lineCount} lines; ${ranges} (task ${task.id}) moved to fit.`,
    );
    offerMapAgain(
      task,
      warn(
        `${describePlace(target)}: ${ranges} ${clamped.length === 1 ? 'is' : 'are'} past the end of the file (${document.lineCount} lines), so the nearest lines are shown. The code has changed since this task was mapped.`,
        MAP_AGAIN,
      ),
    );
  }
  return true;
}

/** Runs Map Tasks for the task if the user clicks Map Again. Doesn't wait for the click. */
function offerMapAgain(task: Task, answer: Thenable<string | undefined>): void {
  void Promise.resolve(answer).then((choice) => {
    if (choice === MAP_AGAIN) {
      void vscode.commands.executeCommand(COMMAND_IDS.mapTasks, { kind: 'task', task });
    }
  });
}

/** Asks which target to open, from every mapped task on the active board. */
async function chooseTarget(
  { boards, tasks, mappings }: OpenTargetServices,
  pick: PickOne,
): Promise<OpenTargetArgs | undefined> {
  const board = boards.active();
  if (!board) {
    void vscode.window.showWarningMessage('Import tasks first: there is no work board yet.');
    return undefined;
  }
  const items: TargetItem[] = [];
  for (const task of tasks.list(board.id)) {
    const targets = mappings.get(board.id, task.id)?.targets ?? [];
    targets.forEach((target, targetIndex) => {
      const lines =
        target.chunks.length > 0 ? target.chunks.map(describeChunk).join(', ') : 'Whole file';
      items.push({
        args: { boardId: board.id, taskId: task.id, targetIndex },
        label: describePlace(target),
        description: lines,
        detail: `${task.id} · ${task.title}`,
      });
    });
  }
  if (items.length === 0) {
    void vscode.window.showInformationMessage(
      `No task on "${board.name}" is mapped yet. Run "Task Mapper: Map Tasks to Code" first.`,
    );
    return undefined;
  }
  const choice = await pick(items, {
    title: 'Open Target',
    placeHolder: 'Choose a place in the code to open',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return choice?.args;
}
