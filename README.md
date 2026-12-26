# Twiggy Genie

## Project Description

Twiggy Genie is a constraint-aware AI food commerce assistant built on one rule: **AI understands, the backend enforces safety, and the user confirms every order.** Using Gemini (`gemini-3.5-flash-lite`), a Streamable HTTP MCP server, Fastify, React, and PostgreSQL (Neon), it enforces diet, allergen, open-status, city, budget, and prompt-injection checks server-side. It supports English/Hindi/Hinglish, time- and weather-aware suggestions (Open-Meteo), browser voice input/output, tool traces, preference memory, and live order tracking.

*(Description length verified below the 600-character limit.)*

## Key Features

- **Deterministic Safety & Policy Engine**: Enforces `veg` / `jain` / `eggetarian` / `nonveg` compatibility, strict allergen exclusion (`dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`, `fish`), closed-restaurant rejection (`is_open = false`), city scoping, per-dish vs cart-wide budgets, and ETA limits.
- **Explicit Order Confirmation Gate**: Every order requires `preview_order` (returning a Safety Receipt and single-use 5-minute `confirmation_id`) followed by explicit user confirmation via `POST /api/orders/place`. Autonomous `place_order` tool calls from the LLM are blocked server-side (`CONFIRMATION_REQUIRED`). Orders exceeding `₹2,000` or the user's profile budget require elevated explicit acknowledgement.
- **Prompt-Injection Isolation**: Catalog descriptions (8 flagged adversarial entries across 120 restaurants) are quarantined as untrusted data and never injected into system instructions.
- **Gemini + Basic Mode Fallback**: Streams responses via SSE using `@google/genai` (`ai.interactions.create`, `store: false`) with automatic fallback to deterministic Basic Mode when Gemini is unavailable or `GEMINI_API_KEY` is unset.
- **Visible Tool Traces (G1)**: Real-time MCP execution traces display tool names, status, and duration inside the chat UI without exposing private secrets or forbidden fields.
- **Preference Memory (G2)**: Persists soft user preferences (cuisine, spice, dish likes/avoids, budget habits, delivery notes, language) without ever relaxing safety profile rules.
- **Live Order Tracking (G3)**: Tracks order lifecycle (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` or `CANCELLED`) with status history and cancellation rules.
- **Hinglish & Multilingual Support**: Handles English, Hindi (Devanagari), and Roman Hindi/Hinglish queries.
- **Contextual Recommendations**: Detects IST meal periods (`breakfast`, `lunch`, `evening_snacks`, `dinner`, `late_night`), checks restaurant `open_hours`, and fetches live weather from Open-Meteo (free, no API key, 15-minute city cache, graceful fallback when unavailable).
- **Voice Ordering**: Push-to-talk Web Speech API input (`en-IN`, `hi-IN`) and optional sanitized `speechSynthesis` output integrated into the chat input with text fallback.
- **Group Ordering**: Multi-participant shared sessions (`/groups`) with unique 8-character join codes/share links, participant-attributed cart items (`Added by <name>`), strict item-ownership isolation, group-wide strictest-diet (`jain > veg > eggetarian > nonveg`) and union-allergen safety checks, owner-only Safety Receipt preview/checkout with confirmation replay prevention, high-value `>₹2,000` acknowledgement, and read-only chat awareness.

## Project Structure

```text
.
├── backend/                 # Fastify API, auth, commerce, policy engine, MCP server, agent
│   ├── agent/               # Orchestrator, GeminiProvider, BasicModeProvider, intent & context
│   ├── auth/                # Bcrypt auth, opaque session tokens, profile validation
│   ├── chat/                # Conversation, message, and preference memory stores
│   ├── commerce/            # Discovery, cart, group ordering policy/store, Safety Receipt, order simulator
│   ├── mcp/                 # Official MCP SDK server + Streamable HTTP handler (/mcp)
│   ├── policy/              # Pure deterministic safety rules & prompt-injection sanitizer
│   └── routes/              # Auth, commerce, group ordering, and chat/SSE HTTP routes
├── database/                # Drizzle ORM schema, migrations, connection, dataset import/verify
├── docs/                    # Dataset audit report (DATASET_AUDIT_REPORT.md)
├── public/assets/aistudio/  # Canonical supplied dataset (120 restaurants, 3,000 dishes, 40 intents)
├── shared/types/            # Shared TypeScript contracts
├── src/                     # React 19 + Vite + Tailwind CSS SPA
├── tests/                   # Vitest unit, integration, and regression test suites
├── validation/              # Dataset parser, integrity validator, and prompt-injection auditor
└── server.ts                # Integrated Fastify + Vite (dev) / static dist (prod) entry point
```

## Setup Instructions

1. **Install dependencies**
   ```bash
   npm install
   ```
2. **Configure environment variables**
   Copy `.env.example` to `.env` and populate values (see [Environment Variables](#environment-variables)).
   ```bash
   cp .env.example .env
   ```
3. **Database setup & dataset seeding (PostgreSQL / Neon)**
   Ensure `DATABASE_URL` and `DATABASE_URL_UNPOOLED` point to your PostgreSQL database:
   ```bash
   npm run db:check     # Verify database connectivity
   npm run db:migrate   # Apply Drizzle migrations
   npm run db:import    # Seed canonical 120 restaurants & 3,000 dishes
   npm run db:verify    # Verify imported SQL records
   ```
   *(Do not run migrations against an already-seeded production database unless applying schema updates.)*

## Environment Variables

See [`.env.example`](./.env.example) for safe placeholder templates:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Optional (for LLM mode) | unset | Server-side Gemini API key; falls back to Basic Mode when unset |
| `DATABASE_URL` | Required for runtime DB | unset | Pooled Neon PostgreSQL connection string |
| `DATABASE_URL_UNPOOLED` | Required for migrations | unset | Direct PostgreSQL connection string for Drizzle migrations |
| `PORT` | Optional | `3000` (`server.ts`) / `4000` (`backend/index.ts`) | HTTP listen port |
| `HOST` | Optional | `0.0.0.0` | HTTP bind host |
| `NODE_ENV` | Optional | `development` | Set `production` to serve built assets from `dist/` |
| `MCP_SERVER_PATH` | Optional | `/mcp` | Streamable HTTP MCP endpoint path |
| `LLM_PROVIDER` | Optional | `gemini` | `gemini` or `basic` |
| `LLM_MODEL` | Optional | `gemini-3.5-flash-lite` | Gemini model identifier |
| `LLM_TIMEOUT_MS` | Optional | `60000` | Per-turn LLM timeout (clamped `1000`–`120000` ms) |
| `APP_URL` | Optional | `http://localhost:3000` | Hosted application URL |
| `DISABLE_HMR` | Optional | `false` | Disables Vite HMR file watching when `true` |

## Running Frontend and Backend

- **Development (integrated Fastify + Vite middleware on port 3000)**:
  ```bash
  npm run dev
  ```
- **Production build & start**:
  ```bash
  npm run build
  NODE_ENV=production npm start
  ```
- **Typecheck**:
  ```bash
  npm run lint
  ```
- **Dataset audit**:
  ```bash
  npm run audit:dataset
  ```

## Authentication & Demo Access

There are no hardcoded demo user passwords committed to the repository. To use the app locally:
- Create an account through the UI (`POST /api/auth/signup`) with your preferred city, diet, allergens, and optional default budget, then sign in (`POST /api/auth/login`).
- For automated evaluation or MCP testing, generate an isolated ephemeral evaluation bearer token via `POST /api/eval/token` (e.g., passing `{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }`).

## MCP Endpoint & Supported Tools

- **Endpoint**: `POST /mcp` (Streamable HTTP via `@modelcontextprotocol/sdk`, authenticated with Bearer token; `GET`/`DELETE` handled per transport spec).
- **Registered Tools (8)**:
  1. `search_restaurants` — City/diet/allergen/budget/ETA/rating/open-status filtered discovery.
  2. `get_menu` — Restaurant menu annotated with deterministic eligibility and safety notes.
  3. `add_to_cart` — Add, update, or remove dishes (invalidates existing preview confirmations).
  4. `view_cart` — Current cart, line items, subtotal, ETA estimate, and active constraints.
  5. `preview_order` — Live policy revalidation, Safety Receipt, and single-use 5-minute `confirmation_id`.
  6. `place_order` — Places an order strictly with valid `confirmation_id` and required acknowledgement (blocked from autonomous LLM execution).
  7. `track_order` — Fetch owned order snapshot, Safety Receipt, and status history.
  8. `cancel_order` — Cancel an owned order while in `PLACED` or `ACCEPTED` status.

## Running Tests

```bash
npm test
```

Targeted suites (e.g., voice, contextual recommendations, Basic Mode, agent orchestrator):
```bash
npx vitest run tests/voiceAndBonusIntegration.test.ts tests/contextualRecommendations.test.ts tests/agentBasicMode.test.ts tests/issueFixesVerification.test.ts
```

See [`TEST_RESULTS.md`](./TEST_RESULTS.md) for the verified 40-intent evaluation breakdown and regression results.

## Bonus Feature Status

| Bonus Feature | Status | Code & Test Evidence |
| --- | --- | --- |
| **Voice Ordering** | **IMPLEMENTED** | Push-to-talk Web Speech API (`en-IN`, `hi-IN`), interim/final transcripts, sanitized optional `speechSynthesis` TTS, cancellation lifecycle, and text fallback in `src/utils/voice.ts` and `src/components/GenieChatView.tsx`. Verified by `tests/voiceAndBonusIntegration.test.ts` (7 passed). |
| **Hinglish Support** | **IMPLEMENTED** | Roman Hindi/Hinglish and Devanagari intent extraction, quantities, dietary/allergen constraints, and multilingual responses in `backend/agent/intentExtractor.ts`, `backend/agent/basicModeProvider.ts`, and `backend/agent/geminiProvider.ts`. Verified by `tests/agentBasicMode.test.ts` (10 passed) and `tests/voiceAndBonusIntegration.test.ts`. |
| **Contextual Recommendations** | **IMPLEMENTED** | IST meal-period detection (`breakfast`, `lunch`, `evening_snacks`, `dinner`, `late_night`), `open_hours` checks, and Open-Meteo live weather (no API key, 15-min city cache, graceful fallback) in `backend/agent/contextualRecommendations.ts`, `shared/types/context.ts`, `backend/commerce/discovery.ts`, and `backend/routes/chatRoutes.ts`. Verified by `tests/contextualRecommendations.test.ts` (7 passed). |
| **G1 — Visible Tool Traces** | **IMPLEMENTED** | Real-time SSE tool trace rendering in `src/components/McpTracePanel.tsx` and `backend/routes/chatRoutes.ts` with forbidden-key stripping. Verified by `tests/agentOrchestrator.test.ts`. |
| **G2 — Preference Memory** | **IMPLEMENTED** | Persistent soft preferences in `user_preference_memories` (`database/schema.ts`, `backend/chat/store.ts`, `backend/routes/chatRoutes.ts`, `src/components/ProfileView.tsx`) that never relax profile safety rules. Verified by `tests/chatStore.test.ts` and `tests/chatRoutes.test.ts`. |
| **G3 — Live Order Tracking** | **IMPLEMENTED** | Order lifecycle status history, tracking, and cancellation simulator in `backend/commerce/orderSimulator.ts`, `backend/routes/commerceRoutes.ts`, and `src/components/OrdersView.tsx`. Verified by `tests/commerceApi.test.ts`. |
| **Group Ordering** | **IMPLEMENTED** | Four normalized tables (`database/migrations/0005_group_ordering.sql`, `database/schema.ts`), group safety policy & transactional store (`backend/commerce/groupPolicy.ts`, `backend/commerce/groupStore.ts`), 10 authenticated REST routes (`backend/routes/groupOrderRoutes.ts`), read-only agent/Basic Mode awareness, and `src/components/GroupOrderView.tsx` (`/groups` & `?join=CODE`). Verified by `tests/groupOrdering.test.ts` (7 passed) and full suite (135 passed, 0 failed, 3 skipped). |

## Verification Notes

- **Voice Ordering (Implemented — Manual Browser Hardware Check)**: Automated tests verify Web Speech API detection, transcript extraction, error mapping, speech sanitization, `speechSynthesis` invocation/cancellation, and SSR rendering without `SpeechRecognition`. Because physical microphone capture and audible TTS playback cannot be automated in a headless environment, perform a quick manual check in a supported browser (Chrome or Edge) when demoing live voice.
- **Group Ordering (Implemented — Multi-Account Browser Check)**: Automated Fastify `app.inject` multi-account tests (`tests/groupOrdering.test.ts`) and SSR rendering checks cover owner vs participant permissions, join links, group-wide safety enforcement, replay prevention, and order tracking. Live two-account interactive clicking in a browser was not automated in this headless environment; run a quick manual check across two browser profiles or incognito windows when demoing live.

## Known Limitations

- **Database Integration Tests**: Three PostgreSQL-specific integration tests skip when `DATABASE_URL` is absent in the offline test runner.
- **Basic Mode Parsing Nuances**: Two non-blocking nuances exist in deterministic Basic Mode (comma-joined `"no peanuts, I am vegetarian"` in Intent #1 and extra Roman-Hindi words such as `"shaam garam"` in one Hinglish weather query). Live Gemini handles natural phrasing more fluidly, and policy enforcement remains intact in both modes.
- **Deployment Status**: Not yet publicly deployed from this branch. See [`ARCHITECTURE.md`](./ARCHITECTURE.md) and [`AI_USAGE.md`](./AI_USAGE.md) for technical and AI-disclosure details.
