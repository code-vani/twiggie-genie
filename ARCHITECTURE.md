# Twiggy Genie — Architecture

## Core Principle

> **The AI understands the request. The deterministic backend decides what is allowed. The user decides whether to execute the order.**

## System Architecture

```text
+-------------------------------------------------------------------+
|  React 19 + Vite + Tailwind CSS SPA (src/)                        |
|  - Genie Chat (SSE streaming, Voice Web Speech API, optional TTS) |
|  - Visible MCP Tool Traces (G1) & Contextual Weather/Time Badge   |
|  - Explore, Cart Drawer, Safety Receipt Modal, Orders (G3),       |
|    Group Ordering (/groups), Profile & Memories (G2), Trust Lab   |
+-------------------------------+-----------------------------------+
                                | HTTPS (Bearer Token / SSE)
                                v
+-------------------------------------------------------------------+
|  Fastify Backend (server.ts + backend/)                           |
|  - Auth Routes (/api/auth/*, /api/profile*, /api/eval/token)      |
|  - Commerce Routes (/api/restaurants*, /api/cart*, /api/orders*)  |
|  - Group Order Routes (/api/groups*, join links & checkout)       |
|  - Chat & Context Routes (/api/chat/stream, /api/conversations*,  |
|    /api/memories*, /api/context)                                  |
|  - Remote MCP Server (/mcp — Streamable HTTP, 8 tools)            |
+----------------+------------------------------+-------------------+
                 |                              |
                 v                              v
+--------------------------------+  +-------------------------------+
|  Agent Orchestrator            |  |  Deterministic Commerce       |
|  - Intent Extractor (EN/HI/    |  |  & Policy Engine              |
|    Hinglish, tightening-only)  |  |  - Diet, allergen, city, open |
|  - Contextual Signals (IST     |  |    hours, budget & ETA rules  |
|    meal period + Open-Meteo    |  |  - Prompt-injection sanitizer |
|    15-min cached weather)      |  |  - Safety Receipt & single-   |
|  - GeminiProvider (default:    |  |    use confirmation tokens    |
|    gemini-3.5-flash-lite,      |  |  - Atomic order placement &   |
|    Interactions API,           |  |    cancellation rules         |
|    store: false)               |  +---------------+---------------+
|  - BasicModeProvider fallback  |                  |
|  - In-Process MCP ClientBridge |                  v
+--------------------------------+  +-------------------------------+
                                    |  PostgreSQL (Neon)            |
                                    |  via Drizzle ORM              |
                                    |  (19 normalized tables)       |
                                    +-------------------------------+
```

## Request Flow (Chat → Gemini → MCP → Commerce)

1. Client submits `POST /api/chat/stream` with a Bearer token and message (typed or transcribed from Web Speech API).
2. `chatRoutes.ts` authenticates the session, resolves/creates the owned conversation, and persists the user message.
3. `orchestrator.ts` runs:
   - Multilingual intent extraction (`backend/agent/intentExtractor.ts`) detecting language (`en`, `hi`, `hinglish`), dish/restaurant/cuisine filters, tightening-only constraints, and memory requests.
   - Contextual enrichment (`backend/agent/contextualRecommendations.ts`) computing local IST meal period and fetching Open-Meteo weather (15-min per-city cache, bounded timeout, graceful `unavailable` fallback).
   - Tightening-only constraint ledger derived from persisted conversation history and cart state (profile safety rules can never be loosened by chat or memories).
4. The orchestrator emits SSE `conversation`, `tool_start` / `tool_result`, `text_delta`, optional `clarification`, and `done` events.
5. `GeminiProvider` calls `@google/genai` `ai.interactions.create` (`stream: true`, `store: false`) with only the **7 agent-executable tools** (excluding `place_order`).
6. Every tool call flows through `mcpClientBridge.ts` to the in-process `createTwiggyMcpServer` instance over `InMemoryTransport`, enforcing Zod validation, user-ID injection from the authenticated session, policy checks, and forbidden-field stripping.
7. If Gemini fails, times out, or `GEMINI_API_KEY` is absent, the orchestrator falls back to `BasicModeProvider` (except after an uncertain mutating tool timeout marked `UNKNOWN_PENDING`, avoiding unsafe blind replay).

## Authentication & User Isolation

- Passwords hashed with `bcryptjs` (`auth_credentials`).
- Opaque random session tokens hashed with SHA-256 (`auth_sessions.token_hash`), supporting revocation and expiration.
- Isolated evaluation tokens (`POST /api/eval/token`) create `user_type = 'eval'` accounts scoped to their own carts, orders, conversations, and memories.
- Every protected API route and MCP tool resolves `userId` strictly from the verified session token—never from request bodies, query params, or LLM tool arguments.
- Composite foreign key on `chat_messages(conversation_id, user_id)` prevents cross-user message injection at the database level.

## Database Entities & Relationships (`database/schema.ts`)

19 tables managed by Drizzle ORM (`database/migrations/`, including `0005_group_ordering.sql`):

- **Catalog**: `restaurants` (`R001`–`R120`, includes `has_suspicious_content`), `dishes` (`D0001`–`D3000`, FK → `restaurants.id`).
- **Identity**: `users`, `auth_credentials` (1:1 → `users`), `auth_sessions` (N:1 → `users`), `user_profiles` (1:1 → `users`).
- **Commerce**: `carts` (1:1 → `users`, stores active conversational limits), `cart_items` (N:1 → `carts`, FK → `dishes`), `order_preview_confirmations` (single-use 5-min snapshots with `cart_snapshot_hash`, `safety_receipt`, `consumed_at`, `invalidated_at`), `orders` (FK → `users`, `restaurants`, unique `confirmation_id`), `order_items` (immutable snapshots), `order_status_history` (audit log).
- **Group Ordering**: `group_order_sessions` (owner FK → `users`, unique `join_code`, optional unique `order_id` → `orders.id`, status lifecycle & expiry), `group_order_members` (unique `(group_id, user_id)`, `owner` | `participant` role), `group_order_items` (participant-attributed `added_by_user_id`, FK → `dishes`), `group_order_confirmations` (owner-only single-use preview snapshots with `cart_snapshot_hash`, `consumed_at`, `invalidated_at`).
- **Chat & Memory**: `conversations` (unique `(id, user_id)`), `chat_messages` (composite FK → `conversations(id, user_id)`), `user_preference_memories` (unique `(user_id, category, key)`).

## Policy Enforcement & Order Confirmation Flow

- **Pure Policy Modules (`backend/policy/`)**: `allergens.ts`, `diet.ts`, `budget.ts`, `constraints.ts`, `eta.ts`, `promptInjection.ts`, and `engine.ts`.
- **Restaurant Data Quarantine**: 8 suspicious `restaurant.description` records detected by `validation/promptInjectionDetector.ts` are preserved verbatim in DB with `has_suspicious_content = true`, excluded from instruction context, and tagged as untrusted catalog data.
- **Two-Step Order Confirmation**:
  1. `preview_order` revalidates every cart item against live restaurant/dish/policy state, computes ETA (`prep_minutes` + travel estimate), builds the Safety Receipt, and issues a single-use `confirmation_id` expiring in 5 minutes.
  2. Any cart modification invalidates outstanding confirmations.
  3. `place_order` requires matching `confirmation_id`, valid unexpired/unconsumed snapshot hash, and explicit `acknowledge: true` when `requiresAcknowledgement` is set (exceeds saved profile budget or `₹2,000` high-value threshold).
  4. `mcpClientBridge.ts` hard-blocks any autonomous LLM attempt to call `place_order` with `CONFIRMATION_REQUIRED`.
- **Cancellation Rules**: Orders can be cancelled only while in `PLACED` or `ACCEPTED` state.

## Streaming & Visible Tool Traces (G1)

- `POST /api/chat/stream` streams Server-Sent Events (SSE) parsed incrementally in `src/utils/sseClient.ts`.
- `McpTracePanel.tsx` displays tool calls (`tool_start` / `tool_result`), status, error codes, and durations.
- Forbidden keys (`user_id`, policy override flags, raw API keys) are stripped from streamed traces and persisted payloads.

## Contextual Recommendation Pipeline

1. Resolves user profile city coordinates from canonical city metadata (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune`).
2. Computes local IST time and maps to one of five meal periods: `breakfast`, `lunch`, `evening_snacks`, `dinner`, `late_night`.
3. Fetches current temperature, humidity, precipitation, and WMO weather code from **Open-Meteo** (no API key) with a bounded timeout and **15-minute in-memory per-city cache**.
4. Checks restaurant `open_hours` alongside `is_open`; never claims an out-of-hours restaurant is open.
5. Contextual ranking is applied **strictly after** hard policy filtering—weather and meal period never bypass diet, allergen, open-status, or budget rules.
6. On timeout, network error, or malformed response, weather reports `status: 'unavailable'` cleanly without inventing conditions.

## Voice Input & Output Pipeline (`src/utils/voice.ts`)

1. **Input**: Push-to-talk control in `GenieChatView.tsx` uses browser `SpeechRecognition` / `webkitSpeechRecognition` with `en-IN` and `hi-IN` selection.
2. **Submission**: Recognized transcript routes strictly through `sendMessageText()`—reusing the exact same chat, Hinglish, policy, and safety pipeline as typed messages.
3. **Output (optional)**: User-controlled TTS toggle uses `window.speechSynthesis`. Before speaking, `sanitizeTextForSpeech()` strips Markdown, fenced code blocks, raw JSON, tool trace labels, URLs, and UUIDs, and selects `hi-IN` when Devanagari text is detected.
4. **Lifecycle & Fallback**: Stops recognition/speech on Cancel, Stop button, New Chat, conversation switch, unmount, manual submit, or toggling TTS off. Unsupported browsers and permission errors display actionable messages while keeping text input always available.

## Group Ordering Architecture (`backend/commerce/groupPolicy.ts`, `groupStore.ts`, `groupOrderRoutes.ts`)

- **Isolation Without Altering Personal Carts**: Group sessions live in four dedicated tables rather than loosening `carts.user_id` uniqueness. Placed group orders bridge cleanly into the existing `orders`, `order_items`, and `order_status_history` tables via `group_order_sessions.order_id` so live tracking (`G3`) and cancellation work seamlessly for the group owner.
- **Endpoints (10 authenticated routes)**: `GET /api/groups`, `POST /api/groups`, `POST /api/groups/join`, `GET /api/groups/:groupId`, `POST /api/groups/:groupId/items`, `PUT /api/groups/:groupId/items/:itemId`, `DELETE /api/groups/:groupId/items/:itemId`, `POST /api/groups/:groupId/preview`, `POST /api/groups/:groupId/checkout`, and `POST /api/groups/:groupId/close`.
- **Group-Wide Safety Policy**: Computes the **strictest diet** (`jain > veg > eggetarian > nonveg`) and the **union of all member allergens** across every participant. Flags city mismatches, owner/minimum budget thresholds, `>₹2,000` high-value acknowledgement, closed restaurants, and prompt-injection descriptions (`R007`, etc.).
- **Ownership & Replay Protection**: Uses 8-character unambiguous random join codes (normalizing raw codes or `?join=CODE` URLs). Only members can view a session; participants can edit/remove only items where `added_by_user_id === userId`. Only the group owner can preview, place, or close the group order. Any item, join, or member restriction change invalidates active confirmations, and `preview` / `checkout` share a full deterministic snapshot hash (`computeCartSnapshotHash`). Drizzle transactions lock session and confirmation rows with `.for('update')`.
- **Read-Only AI Awareness**: `orchestrator.ts` attaches the active group session summary read-only into `AgentContext.activeGroupSummary`. No extra autonomous MCP checkout tools are exposed; both Gemini and Basic Mode direct users to `/groups` for mutations and owner checkout.

## Key Design Trade-Offs

- **In-Process MCP Bridge vs External Hop**: Chat turns invoke `createTwiggyMcpServer` over `InMemoryTransport` to eliminate redundant loopback latency while preserving identical tool contracts and Zod schemas as the remote `/mcp` Streamable HTTP endpoint.
- **Stateless Gemini Interactions (`store: false`)**: Replaying bounded turn steps avoids server-side opaque session drift and ensures the PostgreSQL conversation log remains the single source of truth.
- **Tightening-Only Conversational Constraints**: Users can narrow searches or declare temporary allergies in chat, but relaxing profile diet/allergens requires updating the authenticated Profile explicitly.
- **Deterministic Fallback (`BasicModeProvider`)**: Ensures core ordering, safety, and evaluation reliability even when the LLM API key is missing, rate-limited, or timing out—trading some linguistic fluency for predictable uptime.
- **In-Memory Weather Cache**: Avoids unnecessary external Open-Meteo requests within a 15-minute TTL per city coordinate pair without adding a Redis dependency or database table.
- **Dedicated Group Tables + REST Polling**: Group ordering uses 4 dedicated normalized tables and 10-second foreground polling inside `GroupOrderView.tsx`, avoiding WebSocket infrastructure complexity while keeping owner/participant permissions, transactional locking, and `orders` integration strictly atomic.
