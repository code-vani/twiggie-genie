# Twiggy Genie — System Architecture and Technical Design

## 1. Architectural principles

Twiggy Genie separates conversational intelligence, deterministic enforcement and transaction authorization.

1. The AI interprets user intent.
2. The backend enforces safety and commerce policy.
3. The user explicitly authorizes transactions.

The language model is not trusted to independently enforce dietary restrictions, allergen exclusions, user identity, cart ownership, budget restrictions or order confirmation. Sensitive commerce operations pass through authenticated backend services, validated MCP tools and deterministic policy checks.

## 2. High-level architecture

```text
+--------------------------------------------------------------+
|                    CLIENT APPLICATION                        |
|                                                              |
|                 React 19 + Vite + Tailwind                   |
|                                                              |
| Home | Genie | Explore | Cart | Groups | Orders | Profile    |
| Voice | Tool Traces | Safety Receipt | Trust Lab             |
+------------------------------+-------------------------------+
                               |
                         HTTPS / SSE
                               |
                               v
+--------------------------------------------------------------+
|                      FASTIFY BACKEND                         |
|                                                              |
| Authentication       Commerce Routes       Group Routes      |
| Chat / SSE           Profile & Memory      Context Routes    |
+------------------------------+-------------------------------+
                               |
                +--------------+--------------+
                |                             |
                v                             v
+---------------------------+   +-----------------------------+
|     AGENT ORCHESTRATOR    |   | DETERMINISTIC POLICY ENGINE  |
|                           |   |                             |
| Intent extraction         |   | Dietary compatibility       |
| Constraint handling       |   | Allergen exclusion          |
| Context enrichment        |   | City and open status        |
| Gemini provider           |   | Budget and ETA               |
| Basic Mode fallback       |   | Confirmation enforcement    |
| MCP client bridge         |   | Catalog isolation            |
+-------------+-------------+   +--------------+--------------+
              |                                |
              +---------------+----------------+
                              |
                              v
                  +-----------------------+
                  |       MCP SERVER      |
                  | Official TS MCP SDK   |
                  | Streamable HTTP       |
                  | 8 structured tools    |
                  +-----------+-----------+
                              |
                              v
                  +-----------------------+
                  |   COMMERCE SERVICES   |
                  | Restaurant discovery  |
                  | Dish and menu access  |
                  | Cart management       |
                  | Order preview         |
                  | Order confirmation    |
                  | Tracking and cancel   |
                  | Group ordering        |
                  +-----------+-----------+
                              |
                              v
                  +-----------------------+
                  |   PostgreSQL / Neon   |
                  | Drizzle ORM           |
                  | 19 normalized tables  |
                  +-----------------------+
```

## 3. Technology architecture

| Component | Technology | Responsibility |
|---|---|---|
| Language | TypeScript | Application implementation and shared contracts |
| Frontend | React 19 | User interface |
| Build system | Vite | Development and production bundling |
| Styling | Tailwind CSS | UI styling |
| Backend | Fastify | HTTP API and application services |
| AI integration | Google Gemini | Natural-language understanding and generation |
| SDK | `@google/genai` | Gemini integration |
| Agent transport | Server-Sent Events | Streaming responses |
| Tool protocol | Official TypeScript MCP SDK | Structured tool execution |
| MCP transport | Streamable HTTP | Remote MCP access |
| Database | PostgreSQL | Persistent data |
| Hosting | Neon | Managed PostgreSQL |
| ORM | Drizzle | Database schema and operations |
| Validation | Zod and deterministic modules | Schema and policy validation |
| Testing | Vitest | Automated test execution |
| Weather | Open-Meteo | Contextual weather data |
| Voice input | Web Speech API | Browser speech recognition |
| Voice output | `speechSynthesis` | Browser speech output |

## 4. Frontend architecture

The frontend is a React single-page application built with Vite. It provides both conversational interaction and conventional food-commerce surfaces.

| Application area | Responsibility |
|---|---|
| Home | Entry point and navigation |
| Genie | AI-powered food assistant |
| Explore | Restaurant and dish discovery |
| Cart | Cart review and modification |
| Groups | Group-ordering workflow |
| Orders | Order history and tracking |
| Profile | Dietary restrictions and user settings |
| Trust Lab | Safety-oriented application surface |

The Genie workspace supports typed messages, English/Hindi/Hinglish, conversation context, SSE streaming, tool traces, clarification events, voice input and optional speech output. The frontend presents backend decisions; it does not independently authorize commerce transactions.

## 5. Backend module boundaries

### Authentication

Responsible for registration, login, password hashing, session creation and verification, session expiry/revocation and protected routes.

Passwords use `bcryptjs`. Session tokens are opaque random values; the database stores SHA-256 hashes rather than original bearer tokens. User identity is derived from the verified session.

### Commerce

Responsible for restaurant discovery, menu retrieval, dish selection, cart creation and updates, cart ownership, order preview, Safety Receipt generation, confirmation validation, order creation, tracking, cancellation and group-order operations.

Commerce services are not delegated directly to the language model.

### Policy engine

The policy engine is the enforcement boundary for hard application constraints. It evaluates dietary compatibility, allergen restrictions, restaurant availability, city compatibility, dish/cart budgets, ETA constraints, group compatibility, confirmation validity and suspicious catalog content.

A policy violation must be rejected by the backend regardless of how confidently the model recommends the operation.

## 6. Agent architecture

The agent layer interprets natural-language requests and orchestrates structured operations.

Important modules include:

| Module | Responsibility |
|---|---|
| `types.ts` | Shared agent contracts and tool types |
| `intentExtractor.ts` | Intent and constraint extraction |
| `mcpClientBridge.ts` | Internal MCP client bridge |
| `geminiProvider.ts` | Gemini Interactions API integration |
| `basicModeProvider.ts` | Deterministic fallback provider |
| `providerFactory.ts` | Provider selection |
| `orchestrator.ts` | Agent execution and SSE orchestration |
| `contextualRecommendations.ts` | Meal-period and weather context |

### Intent extraction

The extraction layer converts natural-language requests into structured information such as city, cuisine, dish, restaurant, diet, allergens, budget, ETA, language and clarification requirements. English, Hindi and Hinglish are supported.

### Constraint handling

Hard safety constraints and soft preferences are maintained separately. A saved peanut restriction cannot be removed by an ambiguous request; a Jain profile cannot be overridden by an inferred soft preference. The constraint model is designed to be tightening-only.

### Context enrichment

The contextual recommendation module derives the local IST meal period and fetches weather context from Open-Meteo (`/v1/forecast`, no API key required):
1. **Frontend entry points:** `GenieChatView` loads initial/city context via `GET /api/context` on mount and city changes, skipping that initial fetch when launching directly with an `initialPrompt` so `POST /api/chat/stream` provides turn context without a duplicate concurrent call.
2. **Backend turn & context routes:** `GET /api/context` uses the user's profile city/coordinates, while `POST /api/chat/stream` (`runAgentTurn`) resolves `extracted.city ?? profile.city` (falling back to canonical city coordinates if the requested city differs from the saved profile city), emits `context` on the SSE `conversation` event, and passes compact `CONTEXT` into `GeminiProvider` or `BasicModeProvider`.
3. **Caching, deduplication, cooldown, and diagnostics:** `fetchCityWeather()` uses bounded timeouts (`4000 ms`), a per-city `15 min` TTL cache, concurrent in-flight request deduplication (`inFlightByCache` with per-caller abort isolation), and an HTTP 429 cooldown cache (`Retry-After` clamped `5–300s`, `60s` default) paired with safe structured `[weather]` JSON logs (provider, requested city, HTTP status, duration, cache status, error category; zero coordinates or secrets). When Open-Meteo is unavailable or rate-limited, weather stays explicitly `unavailable` rather than serving expired cache or inventing conditions, while IST meal periods and user-reported weather cues (such as `"It's raining"`) remain supported.

### Provider selection

The provider factory selects the configured provider. The primary provider uses Gemini through `@google/genai` and the Interactions API, with streaming enabled, `store: false`, and token usage (`interaction.usage`) plus `modelCalls` telemetry forwarded into persisted turn metadata. The fallback is BasicModeProvider, which handles supported requests deterministically and uses the same MCP-backed commerce infrastructure.

Provider failures and timeouts are handled by the orchestrator. An uncertain mutating operation must not be blindly replayed.

## 7. MCP architecture

Remote endpoint:

`https://twiggie-genie-4v58.onrender.com/mcp`

The MCP server uses the official TypeScript MCP SDK and Streamable HTTP transport. The application exposes eight structured tools for the food-commerce workflow.

The internal agent connects through an in-process MCP client bridge using the SDK client and in-memory transport. This avoids maintaining a separate internal implementation of the same tools.

### Tool execution path

```text
Gemini / Basic Mode
        |
        v
Agent Tool Request
        |
        v
MCP Client Bridge
        |
        v
MCP Server
        |
        v
Schema Validation
        |
        v
Authenticated User Context
        |
        v
Deterministic Policy Checks
        |
        v
Commerce Service
        |
        v
Structured Tool Result
```

The bridge derives user identity from the authenticated session, does not trust model-supplied user IDs, strips forbidden fields, enforces trusted constraints, sanitizes user-facing traces and blocks autonomous order placement.

## 8. SSE streaming

Chat streaming uses `POST /api/chat/stream`.

The backend authenticates the request, resolves the user's conversation and starts agent orchestration. The orchestrator emits typed events, including:

- `conversation`
- `tool_start`
- `tool_result`
- `text_delta`
- `clarification`
- `done`

This supports incremental response rendering and visible tool activity while the assistant is still generating a response.

## 9. Authentication and user isolation

User identity is established by the verified session, not by an LLM tool argument.

Security properties include password hashing with `bcryptjs`, opaque session tokens, SHA-256 token hashes in the database, session expiry/revocation, authenticated protected routes and ownership checks on commerce and conversation resources.

A composite foreign key on conversation messages enforces the relationship between conversation ownership and message ownership, providing a database-level protection against cross-user message association.

## 10. Deterministic order safety

Order placement uses a preview-and-confirmation model.

```text
User Cart
    |
    v
Policy Validation
    |
    v
Order Preview
    |
    v
Safety Receipt
    |
    v
Single-use Confirmation ID
    |
    v
Explicit User Confirmation
    |
    v
Backend Revalidation
    |
    v
Order Creation
```

The preview records the relevant cart snapshot and a corresponding hash. Confirmation is short-lived, single-use, bound to the previewed cart state, invalidated when the cart changes and rejected when replayed.

Qualifying high-value orders require elevated acknowledgement. The LLM cannot bypass this flow by requesting an autonomous order-placement operation.

## 11. Group ordering architecture

Group ordering supports shared sessions while preserving participant ownership.

Core concepts include group owner, participants, join code, shared session, participant-attributed items, group policy and owner-controlled checkout.

The group policy combines the strictest participant diet and the union of participant allergen restrictions. A participant may contribute items but cannot gain authority over another participant's items. The owner controls final preview and checkout.

The implementation includes group routes, storage and policy modules, UI and automated tests. Group ordering has also been exercised across separate owner and participant sessions, verifying the shared-session workflow and participant-attributed item handling.

## 12. Database architecture

Twiggy Genie uses PostgreSQL hosted on Neon and managed through Drizzle ORM. The documented schema contains 19 normalized tables.

The schema covers:

- Restaurant and dish catalog.
- Users, credentials, sessions and profiles.
- Carts and cart items.
- Order previews and confirmations.
- Orders, order items and status history.
- Conversations and chat messages.
- User preference memories.
- Group sessions, members, items and confirmations.

Migrations are maintained under `database/migrations/`. The group-ordering migration is documented as `0005_group_ordering.sql`.

## 13. Dataset architecture

The canonical dataset contains 120 restaurants, 3,000 dishes and 40 evaluation intents.

Validation checks include JSON/CSV parity, restaurant-to-dish relationships, required fields, record integrity and suspicious catalog content. Eight suspicious restaurant descriptions are flagged and quarantined. The recorded dataset audit reported zero hard validation errors and 100% JSON/CSV parity.

## 14. Voice architecture

Voice input uses the browser Web Speech API with `en-IN` and `hi-IN` recognition configurations. Recognized speech becomes text and enters the ordinary chat flow. Optional speech output uses browser `speechSynthesis`.

Voice does not introduce a separate order-execution path. All requests remain subject to the same backend policy and confirmation requirements.

## 15. Failure handling

| Failure | Handling |
|---|---|
| Gemini unavailable | Basic Mode fallback |
| Missing Gemini API key | Basic Mode |
| Provider timeout | Controlled fallback |
| Invalid tool arguments | Schema validation failure |
| Policy violation | Backend rejection |
| Expired confirmation | Confirmation rejected |
| Replayed confirmation | Replay rejected |
| Unavailable or rate-limited weather | Weather stays explicitly unavailable (bounded 429 cooldown cache, no stale/invented data); meal-period & user cues still supported |
| Unsupported or ambiguous request | Clarification or safe fallback |

An uncertain mutating operation is not automatically replayed because doing so could create duplicate side effects.

## 16. Important API surfaces

| Route family | Responsibility |
|---|---|
| `/api/auth/*` | Authentication |
| `/api/profile*` | User profile |
| `/api/restaurants*` | Restaurant discovery |
| `/api/cart*` | Cart management |
| `/api/orders*` | Order preview, placement and lifecycle |
| `/api/groups*` | Group ordering |
| `/api/chat/stream` | SSE chat |
| `/api/conversations*` | Conversation management |
| `/api/memories*` | Soft preference memory |
| `/api/context` | Contextual recommendation information |
| `/api/eval/token` | Isolated evaluation identity |
| `/mcp` | Remote Streamable HTTP MCP endpoint |

The exact route schemas and validation rules are defined in source code.

## 17. Architectural trade-offs

### Deterministic rules instead of prompt-only safety

A model instruction is not an adequate enforcement boundary for allergies, ownership or order confirmation. The policy engine remains authoritative.

### Shared MCP infrastructure

Internal agent execution and remote MCP access use the same server implementation, reducing divergence between internal and external tool behaviour.

### Basic Mode instead of a dead-end fallback

The fallback provider preserves supported conversational and commerce workflows when Gemini is unavailable.

### Explicit confirmation instead of autonomous checkout

The confirmation step adds friction but prevents the agent from silently executing a transaction.

### Soft memory separated from hard policy

Personalization improves relevance, but remembered preferences cannot weaken explicit safety restrictions.

## 18. Verification boundaries

The following distinctions matter when interpreting test evidence:

- Unit and integration tests provide repeatable coverage but do not prove every possible deployed scenario.
- The MCP server test suite validates the registered tools, schemas and invocation behaviour; the internal agent and remote endpoint share the same server implementation.
- A mocked browser voice test does not prove every browser supports speech recognition.
- Basic Mode evaluation and hybrid live evaluation are reported as separate results.
- A simulated order is not a real payment or restaurant delivery.

City compatibility is checked against the canonical dataset before checkout, and group ordering has been exercised across separate participant sessions. The current verification status is maintained in `TEST_RESULTS.md` and `CURRENT_PHASE.md`.

---

**Core architectural guarantee:** AI is responsible for understanding. The deterministic backend is responsible for enforcement. The user remains responsible for authorization.
