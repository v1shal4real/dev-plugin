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

Open the Command Palette (Cmd/Ctrl+Shift+P) and type **Task Mapper**. Commands marked _placeholder_ show a "coming soon" notification for now.

| Command                                                 | Who         | Will do                                                                                                              |
| ------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Import Tasks                                            | Everyone    | Read a CSV or Excel task file into the active work board and report what was saved and which rows were skipped       |
| Create Board                                            | Leader only | Create a named work board (e.g. "Sprint 12"), make it active, then pick a task file to import into it                |
| Switch Board                                            | Everyone    | Choose the active work board: the one imports go into and the sidebar shows                                          |
| Open Task                                               | Everyone    | Open a task in its own tab, laid out like a Jira ticket (also: click a task in the sidebar)                          |
| Start Work, Submit for Review, Approve, Request Changes | Everyone    | Move a task along To Do → In Development → In Review → Done (also: buttons in a task's tab, or right-click a task)   |
| Map Tasks to Code                                       | Everyone    | Find the files, functions and lines each task touches, in batches; sets each task to Mapped, Needs Review or Failed  |
| Re-index Workspace                                      | Everyone    | Build the code index (files, symbols, recent commits), reading only files changed since the last run                 |
| Open Target                                             | Everyone    | Open a place a task will change, at its lines, with "1 of N" to step through its chunks (also: Open in a task's tab) |
| Next / Previous Chunk                                   | Everyone    | Move to the next or previous chunk of the open target (`Ctrl+Alt+↓` / `Ctrl+Alt+↑` on Mac)                           |
| View Suggestion                                         | Everyone    | Show the AI-suggested fix in a side-by-side diff (placeholder)                                                       |
| Choose AI Service                                       | Everyone    | Pick the AI service, then the model, then paste its API key. Run it again any time to switch                         |
| Set API Key                                             | Everyone    | Save or replace the API key for the AI service you chose. It goes into your OS keychain, not settings                |
| Clear API Key                                           | Everyone    | Remove the stored API key                                                                                            |
| Check AI Connection                                     | Everyone    | Send one tiny test request (no code, no tasks) and say which model answered, or what went wrong                      |

## Task files

Only a **title** column is required. Columns are matched by name, ignoring case and punctuation:

| Field               | Recognised headers (examples)                         |
| ------------------- | ----------------------------------------------------- |
| Title (required)    | Title, Task, Summary, Name, Story                     |
| ID                  | ID, Key, Task ID, Issue key, Ticket                   |
| Expected outcome    | Expected outcome, Outcome, Expected result, Goal      |
| Acceptance criteria | Acceptance criteria, AC, Criteria, Definition of done |
| Notes               | Notes, Comments, Description, Details                 |

Supported files: **CSV** (`.csv`) and **Excel** (`.xlsx`, `.xls`).

- CSV files can use commas, semicolons, tabs or pipes, and quoted cells may contain line breaks.
- In Excel, numbers and dates are read as they appear in the sheet. Hidden and empty sheets are ignored; if more than one sheet has data, Import Tasks asks which one to use. The table does not have to start at cell A1.
- If no title column is found, Import Tasks asks you to map the columns by hand: pick the title column (each choice shows its column letter and an example value), then check or change the other fields and choose **Import**. Columns that were recognised are filled in already.
- Blank rows are ignored; rows without a title are skipped and listed in the import summary by their row number in the file.

## Work boards

Tasks live on work boards, saved per workspace so they survive reloads. One board is **active** at a time: Import Tasks saves into it, and **Switch Board** changes it. A new board becomes active straight away.

- A task's ID comes from the file's ID column, or else from its title, so re-importing the same file into the same board updates the existing tasks instead of duplicating them. Their status and progress are kept.
- Tasks on the board that are missing from a re-imported file are kept, not deleted.
- Acceptance criteria are stored as a list: one per line in the cell, or separated by semicolons.

## Sidebar

The **Tasks** view in the Task Mapper sidebar shows the active board, with its name beside the view title. Tasks are grouped under status headers (Not Mapped, Mapped, Done and so on) in workflow order, each with its task count; statuses with no tasks are left out. Each task shows its title, a status icon and label, and its row in the source file. Hover a task for its ID, expected outcome and number of acceptance criteria.

Click a task to open it (see [Task modal](#task-modal)). Newly imported tasks are all **Not Mapped**. The wand button at the top of the view runs **Map Tasks to Code**, and right-clicking a task maps just that task. Hover a task that needs review or failed to see why. A mapped task has an arrow: open it to see the files the task will change, one entry per place, best match first, each with its function and lines (e.g. `handleLogin · L12–40`, or "Whole file"). Hover an entry for how sure the AI is and why; click it to open the code there (see [Going to the code](#going-to-the-code)). The view updates as soon as you import, switch boards, a task changes or it is mapped again. With no board, or an empty one, it shows an **Import Tasks** button.

## Task modal

Click a task in the sidebar (or run **Task Mapper: Open Task** and pick one) to open it in its own editor tab, laid out like a Jira ticket. Opening a task that is already open brings its tab to the front.

- **Left side:** the expected outcome, the AI's brief, the acceptance criteria and notes from the task file. A task that needs review or failed says why at the top, and if the AI asked a question, it is shown too.
- **Targets:** the places in existing code the task will change, best match first. Each shows the file and function, its lines (e.g. `L42–88`, or "2 chunks" when there are several), how sure the AI is, and why it picked it. **Open** jumps there (see [Going to the code](#going-to-the-code)). A place the AI fixed on re-check has a **Corrected** badge; click it to see what the AI first said, what was wrong and its reason.
- **New code:** functions and files the task needs that don't exist yet, with where each goes, its declaration and every place that will use it.
- **Right side:** status, assignee, a progress bar (0–100%, from the AI's last check against the acceptance criteria), the board, task ID, source row and when it was mapped. A task with no acceptance criteria shows "No criteria" instead of a bar. **Map this task** (or **Map again**) runs Map Tasks to Code for just this task.

The tab updates by itself when the task or its mapping changes, and closes if the task is removed. It uses your VS Code theme. Everything shown is treated as plain text, and the page can't load or run anything of its own beyond its buttons, so text in a task file or an AI answer can't run code. See [Task status](#task-status) for the status buttons.

## Task status

Tasks follow Jira's basic workflow: **To Do → In Development → In Review → Done**. Move a task with the buttons in its tab, by right-clicking it in the sidebar, or with the commands below from the Command Palette (they ask which task, listing only the ones the move applies to):

| Move              | From                                                                          | To             |
| ----------------- | ----------------------------------------------------------------------------- | -------------- |
| Start Work        | To Do, or any mapping status: Not Mapped, Mapped, Needs Review, Failed, Stale | In Development |
| Submit for Review | In Development                                                                | In Review      |
| Approve           | In Review                                                                     | Done           |
| Request Changes   | In Review                                                                     | In Development |

Mapping never sets To Do, so a mapped task can start straight away; a task can't start while it is being mapped. The task tab shows only the moves that apply, with the next step as the main button (or **Map** while the task still needs mapping or review). The sidebar moves the task to its new status group at once, and an open tab updates. A short confirmation shows in the status bar, and the move is logged in the Task Mapper Output panel. Mapping a task again later keeps its workflow status.

## Going to the code

Click a file under a mapped task in the sidebar, **Open** in a task's tab, or **Task Mapper: Open Target** from the Command Palette (it lists every mapped place on the board), opens the file and goes to the place the task will change:

- The first chunk of lines is highlighted, the cursor goes to its first line and it is scrolled to the middle of the screen. Nothing is selected, so typing can't replace the code.
- The status bar shows where you are, e.g. **1 of 3**, with up and down arrows when a place has more than one chunk. **Next** after the last chunk goes back to the first. Keyboard: `Ctrl+Alt+↓` / `Ctrl+Alt+↑` on Mac, `Alt+Page Down` / `Alt+Page Up` elsewhere, only while a chunk is highlighted (change them in Keyboard Shortcuts: search "Task Mapper").
- Hover **1 of 3** to see the task and the lines; click it to stop highlighting. Switching to another file hides it, and coming back shows it again. Closing the file or opening another place ends it.
- A place that is the whole file opens at the top.
- If the file has unsaved changes, it opens as it is in the editor.
- **If the code has changed since mapping:** lines past the end of the file are moved to the nearest lines and a warning offers **Map Again**; a file that was moved or deleted gives a "Target no longer exists" warning with **Map Again**, never an error. **Re-index Workspace** also follows mapped functions that moved (see [Keeping up with code changes](#keeping-up-with-code-changes)).

### Mapped lines in the editor

In any open file, the lines that tasks on the active board will change are marked: a coloured bar beside the line numbers, a light background in the same colour, and a mark in the scroll bar so you can find them in a long file. Each task in a file has its own colour, in board order (six colours, then they repeat). Hover the lines to see the task, the function, how sure the AI is and why. Done tasks and whole-file places are not marked, and lines past the end of the file are left out. The marks update when you map a task again, change its status or switch boards. Turn them off with `taskMapper.editor.showMappedLines`. The lines are the ones saved at mapping time; they move with your typing, but go back to the saved lines on the next redraw (for example after switching files) until **Re-index Workspace** follows the moved code.

## Indexing

**Re-index Workspace** walks the open folder (every folder, in a multi-root workspace), then reads the symbols of each TypeScript, JavaScript and Python file, and reports the totals, e.g. _"Found 42 files to index. Skipped 9: 6 in .gitignore, 2 excluded, 1 secret file. Read 310 symbols from 35 files (5 through VS Code). 7 files have no symbols and are kept by path only."_ It can be cancelled from the notification. Nothing leaves your machine.

Symbols are read with [tree-sitter](https://tree-sitter.github.io/) (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.pyi`). For each one the index keeps its name, kind (function, class, method, interface, type, variable), whether it is exported, its first and last line, and a one-line signature without the body, e.g. `async find(id: string): Promise<User>`. Class members are named `Class.member`. Top-level variables are kept only when exported (or when they hold a function), and variable signatures leave out the value, so constants such as URLs or keys are never copied into the index. For other languages (Go, Java, C#, Rust, …) Task Mapper asks VS Code for the file's symbols, so whatever language extensions you have installed (e.g. the Go extension) fill them in. It waits up to 5 seconds per file. Documents and data files (`.md`, `.json`, `.yaml`, `.html`, `.css` and similar) are not sent to language extensions. Files with no symbols either way are kept by path only, so the mapper still sees them.

If `taskMapper.index.gitContext` is on (the default), Re-index also adds each file's recent commit messages: up to 5 per file from the last 30 days, newest first, first line only. It runs one `git log` per workspace folder. If git isn't installed, the folder isn't a git repository or the workspace isn't trusted, that folder is skipped and the summary says why.

The index is saved in VS Code's storage for this workspace (never in your repo), so it survives reloads. Every file gets a content hash; the next Re-index reads only files whose hash changed, plus new ones, and drops deleted ones. With nothing changed it reports _"Nothing changed since the last index."_ A cancelled run is saved as incomplete and the next run carries on from there. A new version of the extension starts a fresh index.

For Python, module-level functions, classes, variables and `type` aliases are read, plus each class's methods, nested classes and class attributes. Python has no `export`, so a symbol counts as exported when the module's `__all__` lists it or, without `__all__`, when its name doesn't start with `_`. Overloads and property getter/setter pairs become one symbol. Dunder variables (`__all__`, `__version__`) and code under top-level `if`/`try` blocks are skipped.

Left out of the index:

- Anything matched by a `.gitignore` (at any level, including `!` re-includes) or `.git/info/exclude`.
- Dependency, build and cache folders: `node_modules`, `.git`, `dist`, `build`, `out`, `coverage`, `__pycache__`, `.venv` and similar.
- **Secret files, always, even if `.gitignore` re-includes them:** `.env*`, `*.pem`, `*.key`, SSH keys (`id_rsa`…), `credentials*`, `secrets.*`, `.npmrc`, `.netrc` and similar.
- Lockfiles, minified files (`*.min.*`), binary files (by extension, or a null byte in the first 8 KB) and files over the size limit.
- Symlinks, which are not followed.
- Paths in the `taskMapper.index.exclude` setting.

Indexing stops at `taskMapper.index.maxFiles` and warns you; add excludes rather than raising the limit for a very large repo.

### Keeping up with code changes

Once the workspace has been indexed, Task Mapper watches it: when you save, create, rename or delete a file (in VS Code, or outside it, for example by switching git branches), it waits until nothing has changed for 2 seconds, then re-reads only those files into the index. If a folder or a `.gitignore` changed, it re-indexes the whole workspace instead, quietly in the background. Before the first **Re-index Workspace** (or first mapping) it does nothing. While **Map Tasks to Code** runs, changes wait and are applied when it finishes, so the new mappings move with them too.

After each of these updates, and after **Re-index Workspace**, every mapped place on every board whose file changed is checked against the new index:

- **The function moved** (lines added or removed above it, or it grew or shrank): the place takes the function's new lines. A few lines picked inside a function move with it and stay inside it. The sidebar, the task tab and the editor marks show the new lines.
- **The function is gone** (renamed or deleted), or **the file is gone**: the place keeps its old lines and is marked as not found, and the task gets a note saying what is missing (shown when you hover it). A **Mapped** or **Needs Review** task becomes **Stale**, so **Map Tasks to Code** picks it up again. A task that is To Do, In Development, In Review or Done keeps its status, since renaming code is often part of the work; it just gets the note.
- If the function comes back (for example you undo the rename), the place is found again on the next re-index. The task stays Stale until it is mapped again.
- Places that are just lines in a file with no function are left as they are. Files that couldn't be read this time, or that seem gone because indexing was cancelled or hit `taskMapper.index.maxFiles`, are not taken as deleted.
- What changed is written to the Task Mapper Output panel (no pop-ups). Recent commit messages are refreshed only by a full **Re-index Workspace**.

## Mapping

Run **Task Mapper: Map Tasks to Code** (or the wand button on the Tasks view). It maps every task on the active board that is Not Mapped, Failed or Stale; if all are mapped already, it asks whether to map them all again. Right-click a task to map just that one. If there is no code index yet, it builds one first, and if no AI service is chosen yet, it asks for one.

How it works, step by step: before anything is sent to the LLM, Task Mapper picks a shortlist of likely files for each task, on your machine (`src/mapper/shortlist.ts`). It matches the words in the task's title, expected outcome, acceptance criteria and notes against file and folder names, symbol names and signatures, and recent commit messages. Words in the title count for more. A word also matches words that start the same way (`auth` finds `authentication`) and words for the same area of code, so a task about logging in finds `auth/`, `session.ts` or `verifyPassword`. Words found all over the codebase count for less than rare ones. Each task gets at most 25 files; only those files go into the prompt.

The second step builds the request for each batch of tasks (`src/mapper/prompt.ts`). It holds fixed instructions, then each task (id, title, expected outcome, acceptance criteria, notes) with its shortlisted files, then each of those files once: its path, its symbols (name, kind, line range and one-line declaration, up to 40 per file, with the ones a task matched first) and up to 3 recent commit messages. The model is told to use only the listed paths and symbols, to return up to 5 ranked targets per task, and to treat task text (and code) as data, not instructions.

When code sharing allows it (see below), the request also holds code, with line numbers: a shortlisted file of up to 150 lines goes whole; from a longer file only the functions a task matched go, with 2 lines either side, up to 80 lines each and 300 lines per file. With the real code, the model can point at exact lines. Secret files (`.env`, keys) are never sent.

The model can also say a task needs **new code**: a new function (which file, which existing function it goes right after, and with code shown, the exact line it starts at) or a new file (its path, in an existing folder). For each, it gives the name, a one-line declaration, what it is for, and **every place that will use it**: the file, the function there, the line, the line of code that would call it, and a one-line note. The sidebar will show these as "new function" / "new file" entries with a "used in" list (later stories).

If a request would be too long (about 60,000 characters, roughly 15,000 tokens), it drops detail step by step: code down to 100 lines per file, then all code, then commit messages, then declarations, then all but 10 symbols per file, then all but 15, 10 and finally 5 files per task. If it still doesn't fit, the batch has to be split.

The third step checks the AI's reply before anything is saved (`src/mapper/validate.ts`). Every file must be in the index, every function one of that file's functions, and every line range inside the file (the index now records each file's line count). Anything that fails is dropped, not guessed at, and listed in the Output panel, e.g. _"Mapped 7 of 8 tasks (no answer for T-3). Dropped 2 targets: 1 not a file in the index, 1 lines outside the file."_ For a named function the lines always come from the index; with code shown, the AI may narrow them to lines inside it. Small slips are forgiven: `./src/Auth/Login.ts` finds `src/auth/login.ts`, and `logout` finds `AuthService.logout`, when only one file or function matches. Repeats of the same target are merged, and each task keeps its 5 most confident targets.

New code is checked too. A new function must go in a file that exists and must not exist there already; its line is the one the AI gave (if inside the file), otherwise the line after the function it should follow, otherwise the end of the file. A new file must not exist yet, must go in a folder that already has files, and can't look like a secret file. Each place that will use new code must be a real file (and function, if named); its line falls back to the function's first line.

When something fails these checks for a reason the AI might explain (a function that isn't in the file, lines outside the file, a file or folder that doesn't exist, or a "used in" place that doesn't exist), Task Mapper asks the AI once more, in a short second request (`src/mapper/recheck.ts`). It sends each failed item with what the index really has there (the file's functions and length, or files and folders with similar names) and asks why it was added. For each one, the AI must **discard** it (no real reason), **fix** it (a small slip, such as a misspelled name or the wrong file), or say it's **new code** (a function that doesn't exist yet and should be added). Fixes are checked against the index again, so a wrong fix is still thrown away. What passes is kept with a lower confidence (three quarters of the first) and a **correction** flag recording what the AI first said, what was wrong and its reason, so the developer can see what happened. There is only one re-check per batch, and only when something failed; tidy-up drops (over the 5-target limit, repeats) are never sent back.

### Batches, statuses and retries

Tasks go to the AI in batches of 8 (`taskMapper.mapping.batchSize`, 1–20), one batch after another, with a progress notification you can cancel (`src/mapper/batch.ts`). Each batch is saved as soon as it is done, so a failure or a cancel keeps everything mapped so far. Above 50 tasks, Task Mapper first says how many requests and roughly how many tokens it will send, and asks before going on. Code sharing is asked about once per run, listing every file that might be sent.

After a batch, each task gets a status:

- **Mapped**: its best place is at least 50% sure, nothing was corrected and the AI asked nothing.
- **Needs Review**: its best place is under 50% sure, a place was corrected on re-check, nothing was found, or the AI asked a question. The reason shows when you hover the task.
- **Failed**: its batch failed after retries, or the AI skipped it twice. A notification offers **Retry** for just those tasks.

A task that is already further along (To Do, In Development, …) gets its new mapping but keeps its status.

When something goes wrong:

- **Rate limit, busy service, server or network error:** retried up to 3 times, waiting 2, 4 and 8 seconds (or as long as the service asks, up to a minute), then the batch's tasks fail.
- **A reply that isn't valid JSON:** asked once more for valid JSON, then the tasks fail.
- **A request too long for the model, or an answer cut off:** the batch is split in two and each half is sent on its own.
- **The AI skips a task:** it is sent once more on its own, then fails.
- **No service, no key, a refused key, or Cancel:** the run stops. Tasks it didn't reach go back to their earlier status, and the error offers **Choose AI Service** or **Set API Key**.

The Output panel logs each batch (what was checked, dropped and corrected, retries) and a summary, e.g. _"Mapped 6, Needs review 2, Failed 0 (2 requests, 14,200 tokens sent, 1,900 received)."_ Mappings are saved per board in workspace storage and survive reloads.

### Sending code

`taskMapper.llm.codeSharing` decides whether code may go to the AI service:

- **On request** (default): the first time code would be sent to a service, Task Mapper asks, listing the files: **Allow once**, **Always for this workspace**, or **No, outline only**. A yes counts for that service only.
- **Always**: code is sent without asking.
- **Off**: never send code. Only task text, file paths, function names, line numbers, one-line declarations and commit messages are sent. Suggestions are less exact.

A service on your own computer (Ollama, LM Studio on `localhost`) isn't asked about, since nothing leaves the machine; **Off** still means off. A workspace's `.vscode/settings.json` can only make this stricter: a team can set `off` for a repo, but a cloned repo can't turn it up to `always`. Task Mapper writes which files' code it sent, and why, to the Task Mapper Output panel.

An automated test checks all of this end to end (`src/test/privacy.test.ts`). It runs the real Map Tasks to Code command on real files with a fake AI service that records every request that would leave your computer: the mapping requests, retries, the "send valid JSON" request and the re-check. Each test file hides a unique marker in its code, so a marker in a request means that file's code went out. For each setting it checks that no code is sent with **Off**, with **No**, or when the question is closed; that only the shortlisted files' code is sent with **Allow once**, **Always** or a local service; that `.env` and `credentials.json` never are, even when they are in the index and match the task; that the re-check sends no code; that a yes counts for one service only; and that a workspace setting can't turn sharing up.

### AI service

You choose which AI does the mapping; nothing is chosen for you. The first time Task Mapper needs AI (or when you run **Task Mapper: Choose AI Service**), it asks three things:

1. **Which AI service?** Anthropic (Claude), OpenAI, Google Gemini, Mistral, DeepSeek, Groq, OpenRouter, Ollama on your own computer, or another service with an OpenAI-style API (you type its address, e.g. a company proxy or LM Studio).
2. **Which model?** Claude models are offered in a list with their prices; for other services you type the model name, with a link to where the service lists them.
3. **Your API key.** It goes into your OS keychain through VS Code's secret storage, never into `settings.json` or the repo. Each service keeps its own key, so switching back and forth doesn't mix them up. Ollama and other services on your own computer need no key.

The service and model are saved in your user settings, for all workspaces. Run **Check AI Connection** to test them; **Set API Key** and **Clear API Key** change or remove the key of the service you chose.

What is sent is described under [Sending code](#sending-code). Requests ask for JSON in a fixed shape, so replies can be checked. Rate limits and dropped connections get two quick retries. With Claude, if the model declines a request on safety grounds, the API retries it on another model by itself. With other services, Task Mapper adapts if the service doesn't support a request option (for example, it leaves out the JSON format request and relies on the instructions instead).

All other code talks to one `LlmProvider` interface (`src/ai/`), with two kinds of API behind it: Anthropic's, through its official SDK, and the OpenAI-style chat completions API that most other services offer.

## Settings

| Setting                             | Values                           | Default                   | What it does                                                                                                                   |
| ----------------------------------- | -------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `taskMapper.role`                   | `developer`, `leader`            | `developer`               | Only a leader can run **Task Mapper: Create Board**. Set in User settings.                                                     |
| `taskMapper.index.maxFiles`         | number                           | `5000`                    | Stop indexing after this many files                                                                                            |
| `taskMapper.index.maxFileSizeKB`    | number                           | `1024`                    | Skip files larger than this                                                                                                    |
| `taskMapper.index.exclude`          | list of patterns                 | `[]`                      | Extra paths to skip, written like `.gitignore` lines, e.g. `generated/`                                                        |
| `taskMapper.index.gitContext`       | `true`, `false`                  | `true`                    | Add each file's recent commit messages (up to 5, last 30 days) to the index                                                    |
| `taskMapper.llm.provider`           | `anthropic`, `openai-compatible` | empty (asks on first use) | Which kind of AI service maps tasks to code. Easiest set with **Choose AI Service**                                            |
| `taskMapper.llm.model`              | model name                       | empty (asks on first use) | Model name, exactly as the service spells it                                                                                   |
| `taskMapper.llm.baseUrl`            | address                          | empty                     | Address of an OpenAI-compatible service, e.g. `http://localhost:11434/v1` for Ollama. `https://` unless it is on your computer |
| `taskMapper.llm.codeSharing`        | `off`, `onRequest`, `always`     | `onRequest`               | Whether code may be sent to the AI service. See [Sending code](#sending-code). A workspace setting can only make it stricter   |
| `taskMapper.mapping.batchSize`      | 1 to 20                          | `8`                       | Tasks per mapping request                                                                                                      |
| `taskMapper.editor.showMappedLines` | `true`, `false`                  | `true`                    | Mark the lines tasks will change in the editor. See [Mapped lines in the editor](#mapped-lines-in-the-editor)                  |

## Project structure

```
src/
  extension.ts   Entry point: activates the extension and wires modules together
  constants.ts   IDs shared with package.json (views, commands, settings)
  logger.ts      The "Task Mapper" Output channel
  settings/      Typed access to taskMapper.* settings (role, index, LLM)
  commands/      Command palette handlers
  parser/        CSV / Excel task import
  indexer/       Workspace scan and symbol extraction (CodeIndex)
  mapper/        AI mapping of tasks to files, symbols and line ranges
  models/        Shared data types (no vscode imports)
  store/         Tasks, mappings, status and progress, persisted to extension storage
  ai/            LLM provider interface, Anthropic and OpenAI-compatible providers, AI setup, API keys (SecretStorage)
  views/         Sidebar tree, task modal, editor navigation, diff viewer
  watcher/       File change handling, stale detection, re-indexing
  mcp/           Optional localhost MCP server for AI agents
  test/          Extension tests
sample/
  tasks.csv      20 example tasks for trying Import Tasks
  tasks.xlsx     The same tasks in a two-sheet workbook (shows the sheet picker)
  tasks-custom-headers.csv  5 tasks with unusual headers (shows the column picker)
```

Each folder has an `index.ts` describing its job. Import from the folder (`./parser`) rather than reaching into its files.
