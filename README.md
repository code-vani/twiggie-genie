# Twiggy Genie

Constraint-aware AI food commerce agent built around deterministic backend policy enforcement:

> *"The AI understands the request. The backend decides what is allowed. The user decides whether to execute the order."*

## Current Status

**Phase 1A: Project Foundation and Dataset Audit** (see [`CURRENT_PHASE.md`](./CURRENT_PHASE.md) and [`ARCHITECTURE.md`](./ARCHITECTURE.md)).

## Project Structure

```
.
├── backend/              # Fastify HTTP API foundation
├── database/             # Drizzle ORM schema for Neon PostgreSQL
├── docs/                 # Generated audit reports and technical notes
├── public/assets/aistudio/ # Original read-only supplied dataset files
├── shared/               # Shared TypeScript types across modules
├── src/                  # React + Vite frontend shell
├── tests/                # Vitest automated test suites
└── validation/           # Dataset parsing, validation, prompt-injection scan & audit runner
```

## Commands

- Run automated tests:
  ```bash
  npm test
  ```
- Run dataset audit and print full report:
  ```bash
  npm run audit:dataset
  ```
- Run dataset audit and regenerate `docs/DATASET_AUDIT_REPORT.md`:
  ```bash
  npx tsx validation/runAudit.ts --write
  ```
- Typecheck:
  ```bash
  npm run lint
  ```
- Build frontend bundle:
  ```bash
  npm run build
  ```
