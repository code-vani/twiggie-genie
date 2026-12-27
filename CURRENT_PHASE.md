# Twiggy Genie — Current Project Phase

**Last updated:** 27 December 2026  
**Current phase:** Phase 5 — Release Readiness, Evaluation and Submission Preparation  
**Project status:** Latest implementation and M6 evaluation are pushed and deployed on Render; at least one live Render weather check succeeded (Bengaluru, 23.5°C, partly cloudy, 54% humidity), while full live verification and DB integration checks remain.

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

**Status: DEPLOYED WITH PARTIAL LIVE OBSERVATION; INTERMITTENT 429 MONITORING ONGOING**

The latest weather deduplication, HTTP 429 cooldown caching, structured `[weather]` diagnostics, Rule 7/language prompt updates, and `GenieChatView` `initialPrompt` duplicate-fetch skip have been pushed and deployed.

Verified coverage and live status:
- **Automated suite (`tests/contextualRecommendations.test.ts`):** `12 / 12` tests passed (in-flight deduplication, HTTP 429 `Retry-After`/60s cooldown recovery, safe structured `[weather]` logs, `"weather"` / `"weather in Bengaluru"` / `"It's raining"`, and `GeminiProvider` usage telemetry).
- **Render production observation:** Render has returned at least one successful live weather response (`Bengaluru`, `23.5°C`, `Partly cloudy`, `54% humidity`).
- **Operational caveat:** Because Open-Meteo enforces per-IP limits without an API key on Render's shared outbound IPs, this single successful response is recorded strictly as a verified production observation — **not** proof that intermittent HTTP 429 errors under shared Render egress load are permanently eliminated.

Remaining verification:
- Continue monitoring `/api/context`, Render `[weather]` logs (`cacheStatus` / `upstreamHttpStatus`), and degraded `"It's raining"` / `429` behavior under sustained traffic.

### P2 — Database integration tests

**Status: ENVIRONMENT-DEPENDENT**

Three database integration tests were skipped in the recorded shell run because `DATABASE_URL` was unavailable.

Acceptance criteria:
- Run ownership and concurrency tests with a configured test database.
- Record the result separately from the previous skipped run.

### P2 — Final deployment smoke test

**Status: PARTIALLY EXERCISED; REMAINING LIVE CHECKS OPEN**

Acceptance criteria:
- Confirm all deployed Render routes and auth/profile access end-to-end.
- Verify restaurant discovery and cart flow.
- Verify Safety Receipt and confirmation.
- Verify tracking and cancellation.
- Verify chat fallback behaviour.
- Verify live Bengaluru weather response (`23.5°C, partly cloudy, 54% humidity` observed at least once) alongside remaining degraded/429 and contextual recommendation smoke checks.
- Verify group and voice entry points.
- Check deployed Render `[weather]` and server logs for intermittent 429s or uncaught errors.

## 5. Known limitations

- Open-Meteo requires no API key and rate-limits by outbound IP on Render's shared egress pool; despite at least one successful live Bengaluru observation (`23.5°C, partly cloudy, 54% humidity`), intermittent HTTP 429 rate limits can still recur and intentionally keep weather `unavailable` during cooldown.
- Free Tier Gemini `15 RPM` rate limits can still trigger isolated fallbacks on 4+ tool-round turns (`#22` at `--delay-ms=10500`), and USD cost remains unmeasured without a billing API (raw token counts are measured: `180,175` total tokens across `24/24` direct turns).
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
- [x] Contextual recommendation implementation (`12` weather tests + live Render Bengaluru `23.5°C` observation).
- [x] Automated test suite recorded (`142` passed, `0` failed, `3` DB skipped).
- [x] M6 25-intent paced evaluation + token telemetry recorded (`24/25` pass, `24` direct Gemini [`23` pass + `#5` quality fail], `1` fallback `#22`, `180,175` tokens, `UNMEASURED` USD cost).
- [x] Dataset validation recorded.
- [x] Architecture documentation.
- [x] Evaluation documentation.
- [x] Dataset-backed checkout city/address compatibility validation.
- [x] Group ordering exercised across separate owner and participant sessions.
- [x] MCP server automated test suite recorded (8 passing tests).
- [x] Latest implementation and M6 evaluation pushed to repository.
- [ ] Database integration tests rerun with configured `DATABASE_URL`.
- [ ] Remaining end-to-end Render production smoke checks & sustained 429 log review completed.

## 7. Phase exit criteria

Core implementation, the paced M6 evaluation, and the latest repository push are complete, and Render has produced at least one successful live weather reading (`Bengaluru, 23.5°C, partly cloudy, 54% humidity`). Remaining operational checks before final submission are completing the remaining live Render smoke/log checks (without overclaiming that shared-IP Open-Meteo 429s are eliminated) and rerunning the three skipped database integration tests where `DATABASE_URL` is configured.

**Current status: Latest implementation and M6 evaluation pushed/deployed with one verified live Render Bengaluru weather observation; remaining Render smoke checks and DB integration rerun remain.**
