import * as vscode from 'vscode';
import { COMMAND_IDS } from '../constants';
import { getLogger } from '../logger';
import type { WorkBoard } from '../models';
import { SUPPORTED_EXTENSIONS, TaskImportError, openTaskFile, summarizeImport } from '../parser';
import type { ParseResult, TaskFile } from '../parser';
import { isLeader } from '../settings';
import type { BoardStore, ImportOutcome, TaskStore } from '../store';
import { describeMapping, pickColumnMapping } from './columnMapping';

const SHOW_DETAILS = 'Show Details';
const CREATE_BOARD = 'Create Board';

export interface ImportServices {
  boards: BoardStore;
  tasks: TaskStore;
}

/** Explains that tasks need a board, offering leaders a shortcut to create one. */
function showNoBoard(): void {
  if (!isLeader()) {
    void vscode.window.showInformationMessage(
      'There is no work board to import into yet. Ask your team lead to create one.',
    );
    return;
  }
  void vscode.window
    .showInformationMessage('Create a work board first, then import tasks into it.', CREATE_BOARD)
    .then((choice) =>
      choice === CREATE_BOARD ? vscode.commands.executeCommand(COMMAND_IDS.createBoard) : undefined,
    );
}

/** e.g. ' (3 new, 2 updated, 15 unchanged)' on a re-import; nothing when every task is new. */
function outcomeNote({ added, updated, unchanged }: ImportOutcome): string {
  if (updated === 0 && unchanged === 0) {
    return '';
  }
  return ` (${added} new, ${updated} updated, ${unchanged} unchanged)`;
}

function fileNameOf(uri: vscode.Uri): string {
  return uri.path.slice(uri.path.lastIndexOf('/') + 1);
}

async function pickTaskFile(): Promise<vscode.Uri | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Import Tasks',
    filters: { 'Task files': [...SUPPORTED_EXTENSIONS] },
  });
  return picked?.[0];
}

function pickSheet(sheets: readonly string[], fileName: string): Thenable<string | undefined> {
  return vscode.window.showQuickPick(sheets, {
    title: `Import Tasks from ${fileName}`,
    placeHolder: 'This workbook has several sheets. Which one holds the tasks?',
  });
}

/**
 * Reads the tasks, asking the user to map the columns by hand when no title
 * column can be found. Resolves to undefined if the user cancels.
 */
async function readTasks(
  taskFile: TaskFile,
  sheet: string | undefined,
  source: string,
): Promise<ParseResult | undefined> {
  try {
    return taskFile.parse({ sheet });
  } catch (error) {
    if (!(error instanceof TaskImportError) || !error.headerRow) {
      throw error;
    }
    const log = getLogger();
    log.info(`${source}: ${error.message} Asking which columns to use.`);

    const columns = await pickColumnMapping(error.headerRow, source);
    if (!columns) {
      return undefined;
    }
    log.info(`${source}: columns mapped by hand: ${describeMapping(error.headerRow, columns)}.`);
    return taskFile.parse({ sheet, columns });
  }
}

/**
 * Imports a task file into a work board (the active one unless `boardId` is
 * given) and reports what was saved. Pass a file to skip the file picker
 * (e.g. from an Explorer context menu or a test).
 */
export async function importTasks(
  { boards, tasks }: ImportServices,
  file?: vscode.Uri,
  boardId?: string,
): Promise<void> {
  const board: WorkBoard | undefined = boardId ? boards.get(boardId) : boards.active();
  if (!board) {
    showNoBoard();
    return;
  }

  const uri = file instanceof vscode.Uri ? file : await pickTaskFile();
  if (!uri) {
    return;
  }

  const log = getLogger();
  const fileName = fileNameOf(uri);

  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    const taskFile = openTaskFile(fileName, bytes);

    let sheet: string | undefined;
    if (taskFile.sheets.length > 1) {
      sheet = await pickSheet(taskFile.sheets, fileName);
      if (!sheet) {
        return;
      }
    }

    const source = sheet ? `${fileName} (${sheet})` : fileName;
    const result = await readTasks(taskFile, sheet, source);
    if (!result) {
      return;
    }
    const summary = summarizeImport(source, result);

    let message = summary.message;
    if (result.tasks.length > 0) {
      const outcome = await tasks.importTasks(board.id, result.tasks);
      message += ` Saved to "${board.name}"${outcomeNote(outcome)}.`;
      if (outcome.notInFile > 0) {
        log.info(
          `${outcome.notInFile} task(s) on "${board.name}" are not in ${source}; they were kept.`,
        );
      }
    }

    log.info(message);
    for (const line of summary.details) {
      log.warn(line);
    }

    if (summary.details.length > 0) {
      void vscode.window.showWarningMessage(message, SHOW_DETAILS).then((choice) => {
        if (choice === SHOW_DETAILS) {
          log.show(true);
        }
      });
    } else {
      void vscode.window.showInformationMessage(message);
    }
  } catch (error) {
    const message =
      error instanceof TaskImportError
        ? error.message
        : `Could not import ${fileName}: ${error instanceof Error ? error.message : String(error)}`;
    log.error(message);
    void vscode.window.showErrorMessage(message);
  }
}
