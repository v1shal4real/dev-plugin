# Task Mapper

A VS Code extension that maps tasks from a spreadsheet to the files, symbols and line ranges they touch, so developers can jump straight to the right code.

> Status: **M0 — Scaffold.** The extension activates and logs to the Output panel. Features land in later milestones.

## Development

Requirements: Node.js 20+, VS Code 1.146+.

```bash
npm install
npm run compile
```

Press **F5** in VS Code to open an Extension Development Host with Task Mapper loaded. Open **View → Output** and pick **Task Mapper** from the dropdown to see the activation log.

| Script | What it does |
| --- | --- |
| `npm run compile` | Type-check, lint and bundle to `dist/` |
| `npm run watch` | Rebuild on change (used by F5) |
| `npm run lint` | ESLint over `src/` |
| `npm test` | Run extension tests in a VS Code instance |
