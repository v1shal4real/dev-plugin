# Change Log

## [Unreleased]

- DEV-2: Scaffold the extension (TypeScript + esbuild); activate on startup and log to a "Task Mapper" Output channel.
- DEV-6: Module folder structure; stricter tsconfig; ESLint (typescript-eslint recommended) + Prettier; `build`, `format` and `lint:fix` scripts.
- DEV-3: Task Mapper icon in the Activity Bar opening an empty "Tasks" sidebar (`TaskTreeProvider`).
- DEV-4: `taskMapper.role` setting (developer | leader, default developer). "Task Mapper: Create Board" is leader-only (hidden from the palette for developers, guarded in code).
- DEV-5: Placeholder commands in the palette under "Task Mapper": Import Tasks, Create Board, Map Tasks to Code, Re-index Workspace, Open Target, View Suggestion. Each shows a "coming soon" notification.
- DEV-8: CSV task parser (papaparse) with column auto-detection, delimiter detection and skipped-row reporting. "Import Tasks" now reads a CSV and shows an import summary. Sample file at `sample/tasks.csv`.
- DEV-9: Excel task parser (SheetJS) for `.xlsx` and `.xls`, using the same column detection as CSV. Hidden and empty sheets are ignored; a workbook with several data sheets asks which sheet to import. Sample file at `sample/tasks.xlsx`.
- DEV-10: Column mapping fallback. When no title column is detected, Import Tasks asks which column holds the title, then shows a review list to change any field's column before importing. Sample file at `sample/tasks-custom-headers.csv`.
- DEV-11: Create Board asks for a board name and saves an empty work board (`WorkBoard`: id, name, createdBy, createdAt, taskIds) per workspace, so it survives reloads. Names must be unique (ignoring case) and up to 80 characters. Developers get an error: "Only a leader can create work boards. Ask your team lead to create one."
- DEV-12: Task store. Imported tasks are saved per board (spec `Task` model, status Not mapped) and survive reloads; re-importing matches tasks by ID and keeps their status and progress. Boards can be renamed and deleted (with their tasks) in code, and one board is active. New "Switch Board" command; Import Tasks saves into the active board; Create Board goes on to import a file into the new board.
- DEV-13: The Tasks sidebar shows the active board's tasks grouped under status headers (workflow order, with counts, empty statuses hidden). Each task shows its title, a status icon and label, and its source row; the tooltip adds ID, expected outcome and criteria count. The view shows the board name and refreshes on import, board switch and task changes. The empty view has an Import Tasks button.
- DEV-15: File walker for indexing (`src/indexer/fileWalker.ts`). Honours every `.gitignore` and `.git/info/exclude` (via the `ignore` package), built-in excludes (dependency/build folders, lockfiles, minified and binary files), and always skips secret files (`.env*`, keys, credentials). Doesn't follow symlinks; supports multi-root workspaces and cancelling. New settings `taskMapper.index.maxFiles` (5000), `taskMapper.index.maxFileSizeKB` (1024) and `taskMapper.index.exclude`. Re-index Workspace now runs the walk and reports what was found and skipped.
