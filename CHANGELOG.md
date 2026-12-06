# Change Log

## [Unreleased]

- DEV-2: Scaffold the extension (TypeScript + esbuild); activate on startup and log to a "Task Mapper" Output channel.
- DEV-6: Module folder structure; stricter tsconfig; ESLint (typescript-eslint recommended) + Prettier; `build`, `format` and `lint:fix` scripts.
- DEV-3: Task Mapper icon in the Activity Bar opening an empty "Tasks" sidebar (`TaskTreeProvider`).
- DEV-4: `taskMapper.role` setting (developer | leader, default developer). "Task Mapper: Create Board" is leader-only (hidden from the palette for developers, guarded in code).
