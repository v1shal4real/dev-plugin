/**
 * Views
 *
 * Sidebar tree (TreeDataProvider), Jira-style task modal (webview), editor navigation and the suggestion diff viewer.
 */
import * as vscode from 'vscode';
import { VIEW_IDS } from '../constants';
import { ChunkNavigator } from './chunkNavigator';
import { MappedLineDecorations } from './mappedLines';
import { TaskModal } from './taskModal';
import type { TaskModalSources } from './taskModal';
import { TaskTreeProvider } from './taskTreeProvider';

export { ChunkNavigator, NAVIGATOR_CONTEXT_KEY, fitChunk, stepIndex } from './chunkNavigator';
export type { FittedChunk, NavigatorLabel } from './chunkNavigator';
export { MAPPED_LINE_COLORS, MappedLineDecorations, linesForFile } from './mappedLines';
export type { FilePlace, MappedLinesSources, TaskLines } from './mappedLines';
export { TASK_MODAL_VIEW_TYPE, TaskModal } from './taskModal';
export type { OpenTargetArgs, RunCommand, TaskModalSources } from './taskModal';
export { describeChunk, escapeHtml, parseModalMessage, renderTaskModal } from './taskModalHtml';
export type { AllowedMessages, TaskModalMessage, TaskModalModel } from './taskModalHtml';
export {
  TARGET_CONTEXT,
  TASK_CONTEXT_PREFIX,
  TaskTreeProvider,
  describeLines,
  describeTargetLines,
  groupByStatus,
  statusIcon,
} from './taskTreeProvider';
export type {
  StatusNode,
  TargetNode,
  TaskNode,
  TaskTreeNode,
  TaskTreeSources,
} from './taskTreeProvider';

export interface Views {
  taskTree: TaskTreeProvider;
  taskModal: TaskModal;
  chunkNavigator: ChunkNavigator;
}

/** Creates the sidebar and the task modals, and ties their lifetime to the extension. */
export function registerViews(context: vscode.ExtensionContext, sources: TaskModalSources): Views {
  const taskTree = new TaskTreeProvider(sources);
  const taskModal = new TaskModal(sources, context.extensionUri);
  const chunkNavigator = new ChunkNavigator();
  const mappedLines = new MappedLineDecorations(sources);
  const taskTreeView = vscode.window.createTreeView(VIEW_IDS.tasks, {
    treeDataProvider: taskTree,
    showCollapseAll: true,
  });

  // Shows the active board's name beside the view title.
  const showBoardName = () => {
    taskTreeView.description = sources.boards.active()?.name;
  };
  showBoardName();

  context.subscriptions.push(
    taskTree,
    taskTreeView,
    taskModal,
    chunkNavigator,
    mappedLines,
    sources.boards.onDidChange(showBoardName),
  );
  return { taskTree, taskModal, chunkNavigator };
}
