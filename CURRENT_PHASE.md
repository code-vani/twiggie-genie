# Current Phase: Phase 4B-1 — Backend Agent Foundation + Basic Mode + Chat Routes + SSE

## Completed in Phase 1A – 4A
- Full dataset audit, Drizzle PostgreSQL schema & migrations (`0000`–`0004`), and canonical dataset load (`120` restaurants, `3,000` dishes).
- Authentication & user profile system (`users`, `auth_credentials`, `auth_sessions`, `user_profiles`, `POST /api/auth/*`, `GET/PUT/PATCH /api/profile*`, `POST /api/eval/token`).
- Centralized deterministic policy engine (`backend/policy/*`, `shared/types/policy.ts`).
- Deterministic Commerce API (`carts`, `cart_items`, `order_preview_confirmations`, `orders`, `order_items`, `order_status_history`), full snapshot integrity binding, `FOR UPDATE` single-use confirmations, and live Neon concurrency verification.
- Remote Streamable HTTP MCP Server (`/mcp`) using `@modelcontextprotocol/sdk` with Bearer auth and all eight exact strict-schema tools.
- Phase 4A applied & verified live on Neon: `conversations`, `chat_messages` (with composite ownership FK `chat_messages_conversation_user_fk`), and `user_preference_memories` (unique `(user_id, category, key)` + explicit-over-inferred precedence).

## Implemented in Phase 4B-1
- Shared SSE and agent request types in `shared/types/agent.ts`.
- `backend/agent/` modular backend:
  - `types.ts`: `AgentModelProvider` interface, tool declarations (excluding autonomous `place_order`), error types, constants (`MAX_AGENT_TOOL_ROUNDS = 6`).
  - `intentExtractor.ts`: deterministic multilingual (`en` / `hi` / `hinglish`) intent, tightening-only constraint, ambiguity, diet-conflict, and explicit soft memory extractor.
  - `mcpClientBridge.ts`: in-process `@modelcontextprotocol/sdk` `Client` + `InMemoryTransport` linked directly to `createTwiggyMcpServer`, enforcing server-derived `userId`, trusted constraints, forbidden-key stripping, secret-sanitized tool traces, and hard-blocked autonomous `place_order`.
  - `geminiProvider.ts`: `@google/genai` Interactions API (`ai.interactions.create`, `store: false`, `stream: true`, `User-Agent: 'aistudio-build'`), timeout + `AbortSignal`, transient retry, and stateless step replay.
  - `basicModeProvider.ts`: genuinely functional deterministic multilingual fallback operating over the same MCP bridge with zero LLM API key required.
  - `providerFactory.ts`: resolves `LLM_PROVIDER`, `LLM_MODEL`, and `LLM_TIMEOUT_MS` with clean fallback to Basic Mode.
  - `orchestrator.ts`: bounded agent orchestration, provider failure fallback with `system_note`, safe soft memory persistence, conversation metadata updates, and typed SSE emission.
- `backend/routes/chatRoutes.ts` wired into `backend/app.ts` with `createDrizzleChatStore(getDb)`:
  - Conversation CRUD: `GET/POST /api/conversations`, `GET/PATCH/DELETE /api/conversations/:id`, `GET /api/conversations/:id/messages`
  - Preference Memory CRUD: `GET/POST /api/memories`, `PATCH/DELETE /api/memories/:id`
  - Authenticated SSE stream: `POST /api/chat/stream` with `reply.hijack()`, `X-Accel-Buffering: no`, and `AbortController` cleanup on response disconnect.
- Tests: `tests/agentBasicMode.test.ts`, `tests/agentOrchestrator.test.ts`, `tests/chatRoutes.test.ts`.

## Pending / Next Phases (Awaiting Approval)
- Phase 4B-2 / 4C: Frontend Genie workspace using `fetch()` + `ReadableStream` SSE, live cart, tool trace drawer, Safety Receipt confirmation modal calling `POST /api/orders/place`, preference memories panel, and order tracking/cancellation.
- Phase 4D: Voice, group ordering, and end-to-end polish (roadmap items).
