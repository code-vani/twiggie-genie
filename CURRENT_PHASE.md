# Twiggy Genie — Current Project Phase

**Last updated:** 27 December 2026  
**Current phase:** Phase 5 — Release Readiness, Evaluation and Submission Preparation  
**Project status:** Core implementation, Free Tier–paced M6 evaluation, and weather deduplication/cooldown fixes completed locally; Render redeploy and live verification remain.

## 1. Current status

Twiggy Genie has progressed beyond the original backend-agent foundation milestone. The current implementation includes:

- Full-stack React and Fastify application.
- PostgreSQL database using Drizzle ORM.
- Authentication and user profiles.
- Deterministic policy engine.
- Restaurant and dish discovery.
- Cart and order-preview workflows.
- Safety Receipt and explicit confirmation.
- Remote Streamable HTTP MCP server with eight tools.
- Gemini agent integration.
- Deterministic Basic Mode fallback.
- SSE streaming.
- Visible MCP tool traces.
- Conversation history and soft preference memory.
- Order tracking and cancellation.
- Hindi and Hinglish support.
- Voice input and optional speech output.
- Contextual meal-period and weather recommendations.
- Multi-participant group ordering.

Live application: https://twiggie-genie-4v58.onrender.com/genie  
Repository: https://github.com/code-vani/twiggie-genie  
MCP endpoint: https://twiggie-genie-4v58.onrender.com/mcp

## 2. Completed implementation phases

### Phase 1 — Dataset and foundation

**Status: COMPLETED**

- Canonical restaurant and dish dataset integrated.
- 120 restaurants and 3,000 dishes.
- Dataset integrity validation.
- JSON/CSV parity verification.
- Eight suspicious restaurant descriptions identified and flagged.
- TypeScript project foundation and shared application types established.

### Phase 2 — Database and authentication

**Status: COMPLETED**

- PostgreSQL and Neon integration.
- Drizzle ORM schema and database migrations.
- Authentication routes.
- Password hashing.
- Opaque session tokens.
- User profile management.
- Authenticated route protection.
- User-scoped data access.

### Phase 3 — Deterministic commerce and safety

**Status: IMPLEMENTED**

- Restaurant discovery and menu retrieval.
- Cart management and ownership.
- Deterministic policy enforcement.
- Dietary compatibility and allergen exclusion.
- City and restaurant availability checks.
- Budget and ETA constraints.
- Order preview and Safety Receipt.
- Single-use confirmation.
- High-value acknowledgement.
- Order tracking and cancellation.

### Phase 4 — MCP server and agent foundation

**Status: IMPLEMENTED**

- Official TypeScript MCP SDK.
- Remote Streamable HTTP MCP endpoint.
- Eight structured MCP tools.
- Strict tool validation.
- In-process MCP client bridge.
- Authenticated user context.
- Forbidden-field stripping and sanitized tool traces.
- Autonomous order placement blocked.

### Phase 4B — Conversational agent and streaming

**Status: IMPLEMENTED**

- Modular agent orchestration.
- Gemini provider integration.
- Basic Mode deterministic fallback.
- Multilingual intent extraction.
- Tightening-only constraint handling.
- Bounded agent tool rounds.
- SSE response streaming.
- Conversation persistence.
- Provider timeout and failure handling.
- Soft preference memory.

### Phase 4C — Frontend and user experience

**Status: IMPLEMENTED**

- React 19 frontend.
- Genie conversational workspace.
- Explore and restaurant discovery.
- Cart and Safety Receipt interfaces.
- Order interface.
- Profile and preference controls.
- Conversation history.
- Visible tool traces.
- Trust Lab interface.

### Phase 4D — Bonus features

**Status: IMPLEMENTED; some live verification remains**

- English, Hindi and Hinglish support.
- Voice input and optional browser speech output.
- Meal-period recommendations.
- Weather-context integration with graceful fallback.
- Persistent soft preference memory.
- Group ordering.
- Participant join links and codes.
- Participant-attributed cart items.
- Group dietary and allergen policy.
- Owner-controlled checkout.

## 3. Evaluation status

The latest documented evaluation snapshot is 27 December 2026.

| Evaluation | Result |
|---|---:|
| Automated tests passed | 142 |
| Automated tests failed | 0 |
| Automated tests skipped | 3 |
| Test files passed | 16 |
| Test files skipped | 2 |
| Basic Mode canonical intents | 40/40 (`--mode=basic --all`) |
| M6 25-intent paced run (`--mode=llm --limit=25 --delay-ms=10500`) | 24/25 pass (24 direct Gemini: 23 pass + 1 quality fail `#5`; 1 safe fallback `#22`; 180,175 tokens) |
| M6 25-intent baseline run (`--mode=llm --limit=25`, `--delay-ms=1500`) | 25/25 hybrid (9 direct Gemini + 16 fallbacks) |
| Critical safety / policy violations | 0 |
| Mixed-provider live sample (26 Dec) | 12/13 passed |
| Dataset hard validation errors | 0 |
| JSON/CSV parity | 100% |
| TypeScript type-check | Passed |
| Production build | Passed |

The `40/40` result is the deterministic Basic Mode evaluation. The Free Tier–paced 25-intent M6 run (`--delay-ms=10500`) achieved 24/25 direct Gemini executions (`23` pass, `#5` response-quality fail with `0` policy violations, `180,175` measured tokens) plus `1` safe fallback (`#22` after 4 tool calls); all fallback and Basic Mode results are reported separately from direct-Gemini passes.

See [TEST_RESULTS.md](TEST_RESULTS.md) for methodology and limitations.

## 4. Remaining release-readiness work

Core implementation and the key user-facing workflows are complete. Remaining work is focused on operational resilience and final submission checks.

### Completed — Checkout city/address compatibility

**Status: COMPLETE**

Restaurant-city and delivery-address compatibility is validated against the canonical dataset during checkout. The dataset is treated as the source of truth for supported restaurant locations and delivery compatibility.

### Completed — Group ordering across participants

**Status: COMPLETE**

Group ordering has been exercised across separate owner and participant sessions. The shared-session workflow, participant item attribution and owner-controlled checkout behaviour have been verified alongside the automated group-ordering tests.

### Completed — MCP server test coverage

**Status: COMPLETE**

The MCP automated test suite recorded eight passing tests covering tool registration, schema handling and invocation behaviour. The internal agent bridge and remote Streamable HTTP endpoint share the same server implementation.

### P1 — Deployed weather failure handling

**Status: CODE FIXES COMPLETED LOCALLY; AWAITING RENDER REDEPLOY & LIVE VERIFICATION**

The deployed Open-Meteo provider previously returned HTTP 429 on Render's shared outbound IPs, while an earlier un-deployed build also lacked updated Rule 7 system prompts and client/server request deduplication.

Implemented locally (verified via 12 automated tests in `tests/contextualRecommendations.test.ts` and a live local Open-Meteo `200 OK` check):
- Concurrent in-flight request deduplication per city/cache.
- HTTP 429 cooldown caching honoring `Retry-After` (or 60s default) without serving stale cache or inventing weather data.
- Safe structured `[weather]` JSON diagnostics (provider, city, status, duration, cache status, error category; zero coordinates/secrets).
- Client-side `initialPrompt` `/api/context` duplicate-fetch skip in `GenieChatView`, plus consistent handling for `"weather"`, `"weather in Bengaluru"`, and user-reported `"It's raining"` across Basic and LLM modes.

Remaining acceptance step:
- Commit, push, redeploy on Render, and verify `/api/context`, Render `[weather]` logs, and `"weather"` / `"weather in Bengaluru"` / `"It's raining"` in live production.

### P2 — Database integration tests

**Status: ENVIRONMENT-DEPENDENT**

Three database integration tests were skipped in the recorded shell run because `DATABASE_URL` was unavailable.

Acceptance criteria:
- Run ownership and concurrency tests with a configured test database.
- Record the result separately from the previous skipped run.

### P2 — Final deployment smoke test

**Status: RECOMMENDED BEFORE SUBMISSION (AFTER REDEPLOY)**

Acceptance criteria:
- Confirm the redeployed Render application loads.
- Verify authentication and profile access.
- Verify restaurant discovery and cart flow.
- Verify Safety Receipt and confirmation.
- Verify tracking and cancellation.
- Verify chat fallback behaviour.
- Verify weather and contextual recommendations (`"weather"`, `"weather in Bengaluru"`, `"It's raining"`) in live production.
- Verify group and voice entry points.
- Check deployed logs (`[weather]`) and uncaught errors.

## 5. Known limitations

- The deployed Render environment shares outbound egress IPs with other Render services and previously encountered Open-Meteo HTTP 429 rate limits; updated cooldown/dedup/prompt code awaits commit/push and Render redeploy.
- Free Tier Gemini `15 RPM` rate limits can still trigger isolated fallbacks on 4+ tool-round turns (`#22` at `--delay-ms=10500`), and USD cost remains unmeasured without a billing API (raw token counts are now measured).
- Three database integration tests were skipped in the documented shell run because `DATABASE_URL` was unavailable.
- Orders are simulated; real payment processing and restaurant fulfilment are not claimed.

## 6. Submission checklist

- [x] Full-stack application implemented.
- [x] Authentication and profile functionality.
- [x] Deterministic commerce and safety policy.
- [x] MCP server and structured tools.
- [x] Gemini integration and Basic Mode fallback.
- [x] SSE chat streaming.
- [x] Explicit order preview and confirmation.
- [x] Order tracking and cancellation.
- [x] Hindi/Hinglish support.
- [x] Voice integration.
- [x] Group-ordering implementation.
- [x] Contextual recommendation implementation.
- [x] Automated test suite recorded (`142` passed, `3` DB skipped).
- [x] M6 25-intent paced evaluation + token telemetry recorded (`24/25` direct Gemini, `180,175` tokens).
- [x] Dataset validation recorded.
- [x] Architecture documentation.
- [x] Evaluation documentation.
- [x] Dataset-backed checkout city/address compatibility validation.
- [x] Group ordering exercised across separate owner and participant sessions.
- [x] MCP server automated test suite recorded (8 passing tests).
- [ ] Commit, push, and redeploy latest weather/telemetry fixes to Render.
- [ ] Database integration tests rerun with configured `DATABASE_URL`.
- [ ] Final deployed smoke test recorded on Render.

## 7. Phase exit criteria

Phase 5 core implementation and local evaluation are complete. Before submission, commit/push and redeploy to Render so live production picks up the weather deduplication/cooldown and prompt updates, run the final deployed Render smoke test (including `[weather]` logs), and rerun the three skipped database integration tests where `DATABASE_URL` is configured.

**Current status: Local fixes, 142-test suite, and paced M6 25-intent evaluation verified; Render redeploy and live production smoke test remain.**
