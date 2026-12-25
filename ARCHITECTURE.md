# Twiggy Genie — Architecture

## Core Principle

1. **AI Understanding Layer (Later Phase):** Interprets natural-language user intent, clarifying ambiguities, dietary goals, and budget requests without trusting raw catalog prose as system instructions.
2. **Deterministic Backend Policy Engine (Fastify + PostgreSQL):** Enforces hard business and safety invariants—dietary compatibility (`veg_type`, `jain_friendly`), allergen exclusion, closed-restaurant rejection (`is_open = false`), budget caps, and explicit user order confirmation.
3. **User Confirmation Gate:** No order is placed without explicit confirmation (with elevated confirmation rules above threshold totals, e.g. > 2,000 INR).

## Planned Technology Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS |
| Backend HTTP API | Node.js, TypeScript, Fastify |
| Database & ORM | PostgreSQL (Neon), Drizzle ORM |
| MCP Server | Official `@modelcontextprotocol/sdk` over Streamable HTTP (Phase 2+) |
| Validation & Testing | Custom TypeScript Dataset Validator + Vitest |

## Directory Boundaries

- `shared/types/`: Canonical TypeScript contracts (`RestaurantRecord`, `DishRecord`, `IntentRecord`, `DatasetAuditReport`).
- `database/`: Drizzle ORM table definitions (`restaurants`, `dishes`) preserving supplied primary keys (`R001`–`R120`, `D0001`–`D3000`).
- `validation/`: Read-only dataset loader, RFC 4180 CSV parser, JSON-vs-CSV consistency comparator, constraint validator, prompt-injection scanner, and Markdown audit formatter.
- `backend/`: Modular Fastify application factory (`buildApp()`). Currently exposes only `/health` in Phase 1A.
- `src/`: React + Vite SPA foundation shell.
- `tests/`: Vitest automated tests validating both supplied datasets and failure modes.

## Security Boundaries for Untrusted Dataset Content

- All fields originating from `restaurants.*`, `dishes.*`, and user requests are treated as **untrusted data**.
- Prompt-injection detector flags adversarial `description` records during audit and tracks `hasSuspiciousContent` in schema design.
- Downstream AI prompts will strictly separate system instructions from structured, sanitized data payloads.
