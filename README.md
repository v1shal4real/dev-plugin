# Task Mapper

A VS Code extension that maps tasks from a spreadsheet to the files, symbols and line ranges they touch, so developers can jump straight to the right code.

> Status: **M0 — Scaffold.** The extension activates, logs to the Output panel, adds an (empty) Task Mapper sidebar, a role setting and placeholder commands. Features land in later milestones.

## Development

Requirements: Node.js 20+, VS Code 1.146+.

```bash
npm install
npm run build
```

Press **F5** in VS Code to open an Extension Development Host with Task Mapper loaded. Open **View → Output** and pick **Task Mapper** from the dropdown to see the activation log.

| Script                 | What it does                                     |
| ---------------------- | ------------------------------------------------ |
| `npm run build`        | Type-check, lint and bundle to `dist/`           |
| `npm run watch`        | Rebuild on change (used by F5)                   |
| `npm run lint`         | ESLint over the project (`lint:fix` to auto-fix) |
| `npm run format`       | Format everything with Prettier                  |
| `npm run format:check` | Check formatting without changing files          |
| `npm test`             | Run extension tests in a VS Code test instance   |

Install the recommended VS Code extensions (ESLint, Prettier) when prompted: files are then formatted and lint-fixed on save.

## Commands

Open the Command Palette (Cmd/Ctrl+Shift+P) and type **Task Mapper**. All commands are placeholders for now and show a "coming soon" notification.

| Command            | Who         | Will do                                             |
| ------------------ | ----------- | --------------------------------------------------- |
| Import Tasks       | Everyone    | Import a CSV or Excel task file                     |
| Create Board       | Leader only | Create a work board from a task file                |
| Map Tasks to Code  | Everyone    | Find the files, symbols and lines each task touches |
| Re-index Workspace | Everyone    | Rebuild the index of files and symbols              |
| Open Target        | Everyone    | Open a task's target file at the right line         |
| View Suggestion    | Everyone    | Show the AI-suggested fix in a side-by-side diff    |

## Settings

| Setting           | Values                | Default     | What it does                                                               |
| ----------------- | --------------------- | ----------- | -------------------------------------------------------------------------- |
| `taskMapper.role` | `developer`, `leader` | `developer` | Only a leader can run **Task Mapper: Create Board**. Set in User settings. |

## Project structure

```
src/
  extension.ts   Entry point: activates the extension and wires modules together
  constants.ts   IDs shared with package.json (views, commands, settings)
  settings/      Typed access to taskMapper.* settings (role)
  commands/      Command palette handlers
  parser/        CSV / Excel task import
  indexer/       Workspace scan and symbol extraction (CodeIndex)
  mapper/        AI mapping of tasks to files, symbols and line ranges
  models/        Shared data types (no vscode imports)
  store/         Tasks, mappings, status and progress, persisted to extension storage
  ai/            LLM provider interface and progress tracker
  views/         Sidebar tree, task modal, editor navigation, diff viewer
  watcher/       File change handling, stale detection, re-indexing
  mcp/           Optional localhost MCP server for AI agents
  test/          Extension tests
```

Each folder has an `index.ts` describing its job. Import from the folder (`./parser`) rather than reaching into its files.
