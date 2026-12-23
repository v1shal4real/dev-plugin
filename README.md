# Task Mapper

A VS Code extension that maps tasks from a spreadsheet to the files, functions and lines they will change, so developers can jump straight to the right code.

> **Status:** in development. Import, boards, the code index, AI mapping, the task tab, status moves and going to the code all work. Keeping mappings up to date as code changes (M5) is under way.

## Quick start

1. Press **F5** in this repo to open an Extension Development Host with Task Mapper loaded.
2. In that window, open a folder (for example `sample/`).
3. Click the Task Mapper icon in the Activity Bar, then **Import Tasks** and pick `sample/tasks.csv`.
4. Click the wand button to run **Map Tasks to Code**. The first time, it asks which AI service to use ([Ollama](https://ollama.com) is free and runs on your computer).
5. Click a task to open it, then a file under it to jump to the code.

## Contents

- [Commands](#commands)
- [Importing tasks](#importing-tasks)
- [Working with tasks](#working-with-tasks)
- [Going to the code](#going-to-the-code)
- [The code index](#the-code-index)
- [Mapping tasks to code](#mapping-tasks-to-code)
- [Settings](#settings)
- [Development](#development)

## Commands

Open the Command Palette (Cmd/Ctrl+Shift+P) and type **Task Mapper**.

| Command                                                 | What it does                                                                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Import Tasks                                            | Read a CSV or Excel file into the active board and report what was saved and what was skipped  |
| Create Board                                            | Create a named board (e.g. "Sprint 12"), make it active, then import into it. **Leaders only** |
| Switch Board                                            | Choose the active board                                                                        |
| Open Task                                               | Open a task in its own tab, laid out like a Jira ticket                                        |
| Start Work, Submit for Review, Approve, Request Changes | Move a task along To Do → In Development → In Review → Done                                    |
| Map Tasks to Code                                       | Ask the AI which files, functions and lines each task will change                              |
| Re-index Workspace                                      | Rebuild the code index (files, functions, recent commits), reading only files that changed     |
| Open Target                                             | Open a place a task will change, at its lines                                                  |
| Next / Previous Chunk                                   | Step through the chunks of the open place (`Ctrl+Alt+↓` / `Ctrl+Alt+↑` on Mac)                 |
| View Suggestion                                         | Show the AI's suggested change side by side (_placeholder: shows "coming soon"_)               |
| Choose AI Service                                       | Pick the AI service, then the model, then paste its API key                                    |
| Set API Key / Clear API Key                             | Replace or remove the key of the chosen service (kept in your OS keychain)                     |
| Check AI Connection                                     | Send one tiny test request (no code, no tasks) and say which model answered or what went wrong |

## Importing tasks

### Task files

Task Mapper reads **CSV** (`.csv`) and **Excel** (`.xlsx`, `.xls`) files. Only a **title** column is required. Columns are matched by name, ignoring case and punctuation:

| Field               | Headers it recognises (examples)                      |
| ------------------- | ----------------------------------------------------- |
| Title (required)    | Title, Task, Summary, Name, Story                     |
| ID                  | ID, Key, Task ID, Issue key, Ticket                   |
| Expected outcome    | Expected outcome, Outcome, Expected result, Goal      |
| Acceptance criteria | Acceptance criteria, AC, Criteria, Definition of done |
| Notes               | Notes, Comments, Description, Details                 |

- **No title column found?** Import Tasks asks you to pick the columns by hand. Each choice shows its column letter and an example value.
- **CSV:** commas, semicolons, tabs or pipes all work, and quoted cells may contain line breaks.
- **Excel:** values are read as they appear in the sheet. Hidden and empty sheets are ignored. If several sheets have data, you pick one. The table doesn't have to start at A1.
- **Skipped rows:** blank rows are ignored. Rows without a title are skipped and listed by row number in the import summary.
- **Acceptance criteria:** one per line in the cell, or separated by semicolons.

### Work boards

Tasks live on **work boards**, saved per workspace. One board is **active** at a time: imports go into it and the sidebar shows it. A new board becomes active straight away.

- Re-importing the same file into the same board **updates** its tasks instead of duplicating them, keeping their status and progress. A task's ID comes from the ID column, or else from its title.
- Tasks missing from a re-imported file are kept, not deleted.

## Working with tasks

### Sidebar

The **Tasks** view shows the active board, grouped by status (Not Mapped, Mapped, Done…) with a count for each.

- **Click a task** to open it in its own tab. **Right-click** it to map it or move its status.
- **Hover a task** for its ID, expected outcome and number of acceptance criteria, or for why it needs review or failed.
- **A mapped task** folds open to the places it will change, best match first, each with its function and lines (e.g. `handleLogin · L12–40`, or "Whole file"). Hover one for how sure the AI is and why; click it to open the code there.
- The wand button at the top maps the board. With no board, or an empty one, the view shows an **Import Tasks** button.

### Task tab

A task opens in its own editor tab, laid out like a Jira ticket. Opening it again brings its tab to the front.

- **Left:** expected outcome, the AI's brief, acceptance criteria and notes. If the task needs review or failed, the reason is at the top, along with any question the AI asked.
- **Targets:** the places in existing code it will change, each with its file, function, lines, how sure the AI is and why. **Open** jumps there. A **Corrected** badge means the AI fixed this place when asked to re-check it; click it to see what changed and why.
- **New code:** functions and files that don't exist yet, where each goes and every place that will use it.
- **Right:** status, assignee, a progress bar (0–100%, from the AI's last check against the acceptance criteria, or "No criteria"), board, task ID, source row and when it was mapped. **Map this task** maps just this one.

The tab follows your VS Code theme and updates by itself when the task changes. It closes if the task is removed. Everything in it is shown as plain text, so text from a task file or an AI answer can't run code.

### Task status

Tasks follow Jira's basic workflow: **To Do → In Development → In Review → Done**. Use the buttons in the task tab, right-click the task in the sidebar, or run the commands from the Command Palette.

| Move              | From                                                                           | To             |
| ----------------- | ------------------------------------------------------------------------------ | -------------- |
| Start Work        | To Do, or any mapping status (Not Mapped, Mapped, Needs Review, Failed, Stale) | In Development |
| Submit for Review | In Development                                                                 | In Review      |
| Approve           | In Review                                                                      | Done           |
| Request Changes   | In Review                                                                      | In Development |

- A mapped task can start straight away. A task can't start while it is being mapped.
- The task tab shows only the moves that apply, with the next step as the main button (or **Map**, while the task still needs mapping).
- Mapping a task again later keeps its workflow status.

## Going to the code

Click a file under a task in the sidebar, **Open** in the task tab, or run **Open Target**. The file opens at the place the task will change:

- The first chunk of lines is highlighted and scrolled to the middle. The cursor goes to its first line, but nothing is selected, so typing can't replace the code.
- The status bar shows where you are, e.g. **1 of 3**. Step through with its arrows or the keyboard: `Ctrl+Alt+↓` / `Ctrl+Alt+↑` on Mac, `Alt+Page Down` / `Alt+Page Up` elsewhere. After the last chunk it goes back to the first.
- Click **1 of 3** to stop highlighting. Closing the file or opening another place also ends it.
- **If the code has changed:** lines past the end of the file move to the nearest lines, and a deleted file gives a "Target no longer exists" warning. Both offer **Map Again**.

### Mapped lines in the editor

In any open file, the lines tasks on the active board will change are marked with a coloured bar beside the line numbers, a light background and a mark in the scroll bar.

- Each task in a file has its own colour (six colours, then they repeat).
- Hover the lines to see the task, the function, how sure the AI is and why.
- Done tasks and whole-file places are not marked.
- Turn the marks off with `taskMapper.editor.showMappedLines`.

## The code index

The index is Task Mapper's map of your code: every file worth looking at, the functions in it and their recent commits. Mapping works from it. Nothing in it leaves your machine unless you allow it (see [Sending code](#sending-code)).

### Building it

Run **Re-index Workspace** (mapping also builds the index the first time). It reports what it found, e.g. _"Found 42 files to index. Skipped 9: 6 in .gitignore, 2 excluded, 1 secret file. Read 310 symbols from 35 files."_ You can cancel it from the notification.

- **TypeScript, JavaScript and Python** are read by Task Mapper itself ([tree-sitter](https://tree-sitter.github.io/)). For each function, class, method, type or variable it keeps the name, kind, whether it is exported, its lines and a one-line declaration without the body. Values of variables are never copied, so constants like URLs or keys stay out.
- **Other languages** (Go, Java, C#, Rust…) are read through whatever VS Code language extensions you have installed, waiting up to 5 seconds per file.
- **Files with no functions** (docs, data files) are kept by path only, so the AI still sees them.
- **Recent commits** (if `taskMapper.index.gitContext` is on): up to 5 commit messages per file from the last 30 days.
- The index is saved in VS Code's storage for this workspace, never in your repo. The next run reads only files that changed.

<details>
<summary>Python details</summary>

Module-level functions, classes, variables and `type` aliases are read, plus each class's methods, nested classes and attributes. A symbol counts as exported when `__all__` lists it or, without `__all__`, when its name doesn't start with `_`. Overloads and property getter/setter pairs become one symbol. Dunder variables and code under top-level `if`/`try` blocks are skipped.

</details>

### What is left out

- Anything in a `.gitignore` (at any level, including `!` re-includes) or `.git/info/exclude`.
- Dependency, build and cache folders: `node_modules`, `.git`, `dist`, `build`, `out`, `coverage`, `__pycache__`, `.venv` and similar.
- **Secret files, always**, even if `.gitignore` re-includes them: `.env*`, `*.pem`, `*.key`, SSH keys, `credentials*`, `secrets.*`, `.npmrc`, `.netrc` and similar.
- Lockfiles, minified files, binary files, files over the size limit and symlinks.
- Paths in `taskMapper.index.exclude`.

Indexing stops at `taskMapper.index.maxFiles` and warns you. For a very large repo, add excludes rather than raising the limit.

### Keeping up with code changes

Once the workspace has been indexed, Task Mapper watches it. When you save, create, rename or delete a file (also outside VS Code, for example by switching git branches), it waits until nothing has changed for 2 seconds, then re-reads just those files. If a folder or a `.gitignore` changed, it quietly re-indexes everything instead. Changes made while **Map Tasks to Code** runs wait until it finishes.

After each update, every mapped place whose file changed is checked:

- **The function moved** (lines added above it, or it grew or shrank): the place follows it. The sidebar, task tab and editor marks show the new lines.
- **The function or file is gone** (renamed or deleted): the place keeps its old lines and the task gets a note saying what is missing. A **Mapped** or **Needs Review** task becomes **Stale**, so the next mapping picks it up. Tasks in the workflow (To Do, In Development, In Review, Done) keep their status, since renaming code is often part of the work.
- If the function comes back, the place is found again, but the task stays Stale until it is mapped again.
- Plain lines with no function around them stay as they are. Files that couldn't be read, or only look gone because indexing stopped early, are not treated as deleted.

What changed is written to the Task Mapper Output panel. Commit messages are refreshed only by a full **Re-index Workspace**.

## Mapping tasks to code

Run **Map Tasks to Code** (or click the wand button). It maps every task on the active board that is Not Mapped, Failed or Stale; if everything is mapped, it offers to map them all again. Right-click a task to map just that one.

### Statuses after mapping

- **Mapped:** its best place is at least 50% sure, nothing was corrected and the AI asked nothing.
- **Needs Review:** its best place is under 50% sure, a place was corrected, nothing was found, or the AI asked a question. Hover the task to see why.
- **Failed:** the request failed after retries, or the AI skipped the task twice. A notification offers **Retry**.

A task already in the workflow (To Do, In Development…) gets its new mapping but keeps its status.

### Batches and errors

- Tasks are sent 8 at a time (`taskMapper.mapping.batchSize`, 1–20), with a progress notification you can cancel. Each batch is saved as soon as it's done, so a failure or cancel keeps what was mapped.
- Above 50 tasks, Task Mapper first says how many requests and roughly how many tokens it will send, and asks.
- **Rate limit, busy service or network error:** retried 3 times (waiting 2, 4, then 8 seconds, or as long as the service asks), then the batch fails.
- **A reply that isn't valid JSON:** asked once more, then the tasks fail.
- **A request too long, or an answer cut off:** the batch is split in two.
- **The AI skips a task:** it's sent once more on its own, then fails.
- **No service, no key, a refused key, or Cancel:** the run stops, unreached tasks go back to their earlier status, and you're offered **Choose AI Service** or **Set API Key**.

The Output panel logs each batch and a summary, e.g. _"Mapped 6, Needs review 2, Failed 0 (2 requests, 14,200 tokens sent, 1,900 received)."_

### Sending code

`taskMapper.llm.codeSharing` decides whether your code may go to the AI service:

| Value                 | What happens                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `onRequest` (default) | Before code first goes to a service, you're asked, with the file list: **Allow once**, **Always for this workspace** or **No** |
| `always`              | Code is sent without asking                                                                                                    |
| `off`                 | Never. Only task text, file paths, function names, lines, declarations and commit messages are sent. Results are less exact    |

- A yes counts for that one service only.
- A service on your own computer (Ollama, LM Studio on `localhost`) isn't asked about. `off` still means off.
- A repo's `.vscode/settings.json` can only make this stricter: a team can set `off`, but a cloned repo can't turn it up to `always`.
- Secret files are never sent. Which files' code was sent, and why, is written to the Output panel.
- An automated test (`src/test/privacy.test.ts`) checks every request that would leave your computer against each of these rules.

### AI service

Nothing is chosen for you. The first time Task Mapper needs AI (or when you run **Choose AI Service**), it asks three things:

1. **Which service?** Anthropic (Claude), OpenAI, Google Gemini, Mistral, DeepSeek, Groq, OpenRouter, Ollama on your computer, or any other OpenAI-style API (you type its address).
2. **Which model?** Claude models are listed with their prices; for others you type the model name.
3. **Your API key.** It goes into your OS keychain, never into settings or the repo. Each service keeps its own key. Services on your own computer need none.

The service and model are saved in your user settings, for all workspaces.

### How mapping works

<details>
<summary>For developers: the four steps, from shortlist to checks</summary>

1. **Shortlist** (`src/mapper/shortlist.ts`, on your machine). The words of each task are matched against file and folder names, function names and declarations, and commit messages. Title words count more, rare words count more than common ones, and related words match too (`auth` finds `authentication`; a login task finds `session.ts` or `verifyPassword`). Each task gets at most 25 files, and only those go into the request.
2. **Request** (`src/mapper/prompt.ts`). Fixed instructions, then each task with its shortlisted files, then each file once: path, up to 40 functions with lines and declarations, and up to 3 commit messages. If code sharing allows, code goes too, with line numbers: files up to 150 lines whole, otherwise only the matched functions (up to 80 lines each, 300 per file). The AI must use only the listed files and functions, return up to 5 ranked places per task, and treat task text and code as data, not instructions. It may also propose **new code**: a new function or file, with every place that will use it. A request over about 60,000 characters drops detail step by step (less code, no code, no commits, fewer functions, fewer files).
3. **Checks** (`src/mapper/validate.ts`). Every file must be in the index, every function in that file and every line range inside it. Anything else is dropped and logged, never guessed at. Small slips are forgiven when only one match exists (`./src/Auth/Login.ts` finds `src/auth/login.ts`). New code is checked too: a new function must not exist yet, a new file must go in an existing folder and can't look like a secret file.
4. **Re-check** (`src/mapper/recheck.ts`). Items that failed for a reason the AI might explain go back to it once, with what the index really has there. The AI must discard each one, fix it, or call it new code. Fixes are checked again and kept with three quarters of the confidence and a **Corrected** flag recording what was said, what was wrong and why.

All AI calls go through one `LlmProvider` interface (`src/ai/`), with Anthropic's SDK on one side and the OpenAI-style chat API on the other.

</details>

## Settings

| Setting                             | Values                           | Default     | What it does                                                                    |
| ----------------------------------- | -------------------------------- | ----------- | ------------------------------------------------------------------------------- |
| `taskMapper.role`                   | `developer`, `leader`            | `developer` | Only a leader can run **Create Board**. Set in User settings                    |
| `taskMapper.index.maxFiles`         | number                           | `5000`      | Stop indexing after this many files                                             |
| `taskMapper.index.maxFileSizeKB`    | number                           | `1024`      | Skip files larger than this                                                     |
| `taskMapper.index.exclude`          | list of patterns                 | `[]`        | Extra paths to skip, written like `.gitignore` lines, e.g. `generated/`         |
| `taskMapper.index.gitContext`       | `true`, `false`                  | `true`      | Add recent commit messages to the index                                         |
| `taskMapper.llm.provider`           | `anthropic`, `openai-compatible` | empty       | Which kind of AI service to use. Easiest set with **Choose AI Service**         |
| `taskMapper.llm.model`              | model name                       | empty       | Model name, exactly as the service spells it                                    |
| `taskMapper.llm.baseUrl`            | address                          | empty       | Address of an OpenAI-style service, e.g. `http://localhost:11434/v1` for Ollama |
| `taskMapper.llm.codeSharing`        | `off`, `onRequest`, `always`     | `onRequest` | Whether code may be sent to the AI. See [Sending code](#sending-code)           |
| `taskMapper.mapping.batchSize`      | 1 to 20                          | `8`         | Tasks per mapping request                                                       |
| `taskMapper.editor.showMappedLines` | `true`, `false`                  | `true`      | Mark mapped lines in the editor                                                 |

## Development

Requirements: Node.js 20+, VS Code 1.146+.

```bash
npm install
npm run build
```

Press **F5** to open an Extension Development Host with Task Mapper loaded. Its log is in **View → Output → Task Mapper**. Install the recommended extensions (ESLint, Prettier) when prompted, so files are formatted and lint-fixed on save.

| Script                 | What it does                                     |
| ---------------------- | ------------------------------------------------ |
| `npm run build`        | Type-check, lint and bundle to `dist/`           |
| `npm run watch`        | Rebuild on change (used by F5)                   |
| `npm run lint`         | ESLint over the project (`lint:fix` to auto-fix) |
| `npm run format`       | Format everything with Prettier                  |
| `npm run format:check` | Check formatting without changing files          |
| `npm test`             | Run the tests in a separate copy of VS Code      |

### Project structure

```
src/
  extension.ts   Entry point: activates the extension and wires modules together
  constants.ts   IDs shared with package.json (views, commands, settings)
  logger.ts      The "Task Mapper" Output channel
  settings/      Typed access to taskMapper.* settings
  commands/      Command Palette handlers
  parser/        CSV / Excel task import
  indexer/       Workspace scan and symbol extraction (CodeIndex)
  mapper/        AI mapping of tasks to files, functions and lines
  models/        Shared data types (no vscode imports)
  store/         Boards, tasks and mappings, saved in workspace storage
  ai/            AI services, setup and API keys
  views/         Sidebar, task tab, editor navigation and marks
  watcher/       File watcher, line drift and stale detection
  mcp/           Optional localhost MCP server for AI agents (later)
  test/          Extension tests
sample/
  tasks.csv                 20 example tasks for trying Import Tasks
  tasks.xlsx                The same tasks in a two-sheet workbook (shows the sheet picker)
  tasks-custom-headers.csv  5 tasks with unusual headers (shows the column picker)
```

Each folder has an `index.ts` describing its job. Import from the folder (`./parser`) rather than reaching into its files.
