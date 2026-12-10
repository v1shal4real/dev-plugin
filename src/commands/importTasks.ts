import * as vscode from 'vscode';
import { getLogger } from '../logger';
import { SUPPORTED_EXTENSIONS, TaskImportError, openTaskFile, summarizeImport } from '../parser';
import type { ParseResult, TaskFile } from '../parser';
import { describeMapping, pickColumnMapping } from './columnMapping';

const SHOW_DETAILS = 'Show Details';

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
 * Imports a task file and reports what was read. Pass a file to skip the
 * file picker (e.g. from an Explorer context menu or a test).
 * Saving the tasks to a work board arrives with the task store.
 */
export async function importTasks(file?: vscode.Uri): Promise<void> {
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

    log.info(summary.message);
    for (const line of summary.details) {
      log.warn(line);
    }

    if (summary.details.length > 0) {
      const choice = await vscode.window.showWarningMessage(summary.message, SHOW_DETAILS);
      if (choice === SHOW_DETAILS) {
        log.show(true);
      }
    } else {
      void vscode.window.showInformationMessage(summary.message);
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
