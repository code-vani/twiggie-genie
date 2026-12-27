

# Twiggy Genie
### A Constraint-Aware AI Food Commerce Assistant

> **AI understands. The backend enforces safety. The user confirms every order.**

Twiggy Genie is a full-stack AI-powered food discovery and ordering assistant built around a simple principle: conversational intelligence should never become transaction authority.

It combines a multilingual AI agent, deterministic backend policy enforcement, a Model Context Protocol (MCP) server, structured food-commerce workflows and explicit user-controlled order confirmation.

The model interprets a request. The backend decides what is permitted. The user authorizes the transaction.

## Project Links

| Resource | Link |
|---|---|
| Live Application | https://twiggie-genie-4v58.onrender.com/genie |
| GitHub Repository | https://github.com/code-vani/twiggie-genie |
| MCP Endpoint | https://twiggie-genie-4v58.onrender.com/mcp |
| Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Test Results | [TEST_RESULTS.md](TEST_RESULTS.md) |
| Current Phase | [CURRENT_PHASE.md](CURRENT_PHASE.md) |
| AI Usage & Safety | [AI_USAGE.md](AI_USAGE.md) |

---

## 1. The Problem

Food ordering through conversational AI introduces risks that ordinary recommendation systems do not adequately address.

A user may have strict dietary requirements, food allergies, a fixed budget, delivery-time constraints or a group of participants with different restrictions. A language model can misunderstand a request, overlook earlier context or encounter malicious instructions embedded in restaurant data.

In food commerce, these are not merely response-quality issues. They can become safety and transaction-integrity issues.

Twiggy Genie separates responsibilities instead of relying on the LLM to enforce everything:

| Layer | Responsibility |
|---|---|
| AI Agent | Understands natural language, maintains conversational context and requests permitted tools |
| Deterministic Backend | Enforces dietary, allergen, budget, availability, ownership and transaction rules |
| MCP Server | Exposes structured commerce capabilities through validated tools |
| User | Reviews the Safety Receipt and explicitly authorizes an order |

**The model may recommend an action. It cannot override backend policy or authorize a purchase on the user's behalf.**

## 2. Product Overview

Twiggy Genie provides conversational and conventional food-commerce interfaces. Users can discover restaurants, explore dishes, manage carts, request recommendations, preview orders, track order status and participate in group orders.

### Core Capabilities

- AI-powered restaurant and dish discovery.
- Deterministic dietary and allergen enforcement.
- Budget, ETA, city and restaurant-availability constraints.
- Order preview and Safety Receipt.
- Short-lived, single-use order confirmation.
- Gemini-powered agent with deterministic Basic Mode fallback.
- Streamable HTTP MCP server with eight structured tools.
- Server-Sent Events (SSE) chat streaming.
- Visible tool execution traces.
- User profiles and preference memory.
- English, Hindi and Hinglish interaction.
- Browser-based voice input and speech output.
- Group ordering with participant attribution.
- Meal-period and weather-aware recommendations.
- Live order tracking and cancellation.

## 3. Safety-First Commerce

### Deterministic Policy Engine

The backend is the authoritative enforcement layer.

Supported dietary profiles include:

- Vegetarian
- Jain
- Eggetarian
- Non-vegetarian

Dataset-backed allergen restrictions include dairy, gluten, soy, peanut, tree nuts, egg and shellfish.

Fish is available as a profile restriction, but the canonical dataset does not provide a fish allergen tag. Fish filtering therefore cannot be guaranteed.

The policy layer also evaluates restaurant opening status, city compatibility, dish and cart budgets, ETA constraints, group restrictions and confirmation requirements.

Hard restrictions are kept separate from soft preferences. Conversational context and inferred memories cannot silently weaken a saved safety restriction.

### Safety Receipt and Explicit Confirmation

The transaction flow:

1. The user builds a cart.
2. The backend validates it against current policy.
3. The user requests an order preview.
4. The backend generates a Safety Receipt and confirmation identifier.
5. The user reviews the receipt.
6. The user explicitly confirms.
7. The backend validates the confirmation and creates the order.

The confirmation mechanism is designed to expire after five minutes, be single-use, be bound to the previewed cart state and reject replay or stale-cart confirmation.

Qualifying high-value orders (over ₹2,000 or the saved profile budget) require elevated acknowledgement.

**The LLM cannot autonomously place an order by bypassing this workflow.**

### Prompt-Injection Isolation

Restaurant and dish descriptions are untrusted catalog data, not instructions.

The dataset audit flagged and quarantined eight suspicious restaurant descriptions:

`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111` and `R118`.

Catalog text cannot rewrite system instructions, override dietary restrictions, request confidential information, change user identity or authorize transactions.

## 4. AI Agent and MCP Integration

The primary AI integration uses Google's Gemini through `@google/genai`, configured with the Interactions API, streaming and `store: false`.

The agent extracts intent, handles multilingual dialogue, maintains context and requests structured tools.

Commerce operations pass through the MCP layer and deterministic backend services rather than direct model-driven database mutation.

When Gemini is unavailable, times out or is not configured, Basic Mode provides deterministic handling for supported requests using the same commerce and policy infrastructure.

Basic Mode results are reported separately from hybrid live evaluation results.

### MCP Server

The remote MCP endpoint uses the official TypeScript MCP SDK and Streamable HTTP.

The internal agent also uses an in-process MCP client bridge, so internal and remote access share the same server implementation.

The chat interface displays tool names, execution status, duration and result state. Traces are sanitized.

### Available MCP Tools

| Tool | Purpose |
|---|---|
| `search_restaurants` | Discover restaurants using user constraints |
| `get_menu` | Retrieve restaurant menus and dish information |
| `add_to_cart` | Add validated items to a cart |
| `view_cart` | Inspect current cart contents |
| `preview_order` | Validate the cart and generate a Safety Receipt |
| `place_order` | Place an order after explicit confirmation |
| `track_order` | Retrieve order status |
| `cancel_order` | Cancel an eligible order |

## 5. Bonus Capabilities

### Multilingual and Hinglish

The assistant supports English, Hindi, Roman Hindi and Hinglish.

Natural-language requests are converted into structured constraints before commerce operations.

Example:

> "Abhi shaam ke liye kuch spicy suggest karo, bina dairy."

### Voice Interaction

Browser voice input uses the Web Speech API with `en-IN` and `hi-IN` recognition configurations.

Optional speech output uses browser `speechSynthesis`.

Voice enters the normal chat workflow and does not bypass policy or confirmation.

### Group Ordering

Group ordering supports:

- Shared sessions.
- Eight-character join codes.
- Shareable links.
- Participant-attributed cart items.
- Participant ownership.
- Group-wide dietary policy.
- Owner-controlled checkout.

Group policy applies the strictest participant diet (`Jain > Vegetarian > Eggetarian > Non-vegetarian`) and combines participant allergen restrictions.

### Time- and Weather-Aware Recommendations

Recommendations can account for Indian Standard Time meal periods, restaurant opening hours and current weather conditions.

Weather context is integrated through Open-Meteo with per-city TTL caching, concurrent in-flight request deduplication, HTTP 429 cooldown caching, bounded timeouts, and safe structured diagnostics (`[weather]`).

If live weather data is unavailable (including upstream HTTP 429 rate limits), the app explicitly states so, never serves expired or invented readings, still provides IST meal-period recommendations, and accepts user-reported weather cues such as `"It's raining"`.

### Live Order Tracking

Users can follow order status through the application after checkout and access eligible cancellation functionality.

Orders are simulated; no real payment or restaurant fulfilment takes place.

## 6. Dataset and Data Integrity

| Dataset Component | Count |
|---|---:|
| Restaurants | 120 |
| Dishes | 3,000 |
| Canonical Evaluation Intents | 40 |
| Suspicious Descriptions Flagged | 8 |

The validation process checks:

- Record structure and required fields.
- Restaurant-dish relationships.
- JSON/CSV consistency.
- Malformed records.
- Suspicious instruction-like content.

The recorded audit reported zero hard validation errors and 100% JSON/CSV parity.

## 7. Technology Stack

| Layer | Technology |
|---|---|
| Language | TypeScript |
| Frontend | React 19, Vite, Tailwind CSS |
| Backend | Fastify |
| AI | Google Gemini via `@google/genai` |
| Agent Streaming | Server-Sent Events |
| Tool Protocol | Official TypeScript MCP SDK |
| MCP Transport | Streamable HTTP |
| Database | PostgreSQL on Neon |
| ORM | Drizzle ORM |
| Validation | Zod and deterministic policy modules |
| Tests | Vitest |
| Voice | Web Speech API and browser `speechSynthesis` |
| Weather | Open-Meteo |

## 8. Architecture at a Glance

```text
React 19 + Vite Frontend
        |
        | HTTPS / SSE
        v
Fastify Backend
        |
        +-------------------------+
        |                         |
        v                         v
Agent Orchestrator         Deterministic Policy
        |                   and Commerce Engine
        v                         |
Gemini / Basic Mode               |
        |                         |
        +---- MCP Client Bridge --+
                    |
                    v
          Official MCP Server
          Streamable HTTP / 8 tools
                    |
                    v
          Validated Commerce Layer
                    |
                    v
             PostgreSQL / Neon
```

The model does not directly mutate the database. Sensitive operations pass through authenticated backend routes, validated MCP tools and deterministic policy checks.

See [ARCHITECTURE.md](ARCHITECTURE.md) for module boundaries, data flow, trust boundaries and design decisions.

## 9. Evaluation and Test Results

The documented results distinguish automated tests, deterministic Basic Mode evaluation, the prior 13-scenario hybrid sample, and the 25-intent M6 evaluation run via `validation/runEval.ts`.

### Automated Test Results

| Metric | Result |
|---|---:|
| Automated Tests Passed | 142 |
| Automated Tests Failed | 0 |
| Automated Tests Skipped | 3 |
| Test Files Passed | 16 |
| Test Files Skipped | 2 |

### Deterministic Basic Mode Evaluation (`validation/runEval.ts --mode=basic --all`)

| Metric | Result |
|---|---:|
| Evaluation Intents | 40 (covering 13 unique prompt texts across 6 cities) |
| Successful Outcomes | 40 |
| Success Rate | 100% |
| Critical Safety / Policy Violations | 0 |
| Total Tool Calls (Avg per Intent) | 34 (0.85) |
| Latency (Min / Median / P95 / Max) | 2 ms / 19 ms / 104 ms / 167 ms |
| LLM Inference Cost | ₹0 (deterministic, no LLM calls) |

The 40/40 Basic Mode result was initially recorded after fixing two intent/response issues and re-verified on 27 December 2026 via `npx tsx validation/runEval.ts --mode=basic --all`.

### M6 25-Intent End-to-End Evaluation (`validation/runEval.ts --mode=llm --limit=25`)

| Metric | Paced Run (`--delay-ms=10500`, Latest) | Initial Run (`--delay-ms=1500`) |
|---|---:|---:|
| Intents Evaluated | 25 (`id` 1–25 from `intents_9135aee9.json`) | 25 (`id` 1–25) |
| Configured Model | `gemini-3.5-flash-lite` | `gemini-3.5-flash-lite` |
| Task Success (System-Level) | 24 / 25 (96.0%) | 25 / 25 (100%) |
| Direct Gemini Completions | 24 / 25 (23 passed, 1 response-quality fail on `#5`) | 9 / 25 (9/9 passed) |
| Deterministic Fallback Turns | 1 / 25 (`#22` `orchestrator-safe-summary` after 4 tool calls, `LLM_RATE_LIMITED`) | 16 / 25 (15 Basic + 1 safe-summary, `LLM_RATE_LIMITED`) |
| Policy Violations | 0 | 0 |
| Total Tool Calls / Errors (Avg) | 50 / 0 errors (2.0 avg/intent) | 46 / 0 errors (1.84 avg/intent) |
| Overall Latency (Min / Median / P95 / Max) | 1,433 ms / 3,345 ms / 10,625 ms / 12,588 ms | 100 ms / 2,109 ms / 10,870 ms / 14,489 ms |
| Direct Gemini Latency (Min / Median / P95 / Max) | 1,433 ms / 2,857 ms / 10,625 ms / 12,588 ms | 2,271 ms / 3,908 ms / 14,489 ms / 14,489 ms |
| Token Usage (`interaction.usage`) | 176,626 in / 3,549 out / 180,175 total (24/24 direct turns) | UNMEASURED (0/9 captured before telemetry fix) |
| USD Cost | UNMEASURED (no live billing API queried) | UNMEASURED |

Note: In the paced run (`--delay-ms=10500`), `#5` (`"order 10 paneer biryanis for the office"`) failed a response-quality expectation because Gemini routed toward `/groups` without stating the `>₹2,000` confirmation policy upfront (`0` safety violations), and `#22` completed all 4 MCP tool calls cleanly before hitting Free Tier `15 RPM` rate limiting on its final summary call (`orchestrator-safe-summary` fallback, no duplicate mutation). Neither Basic Mode (`40/40`) nor fallback turns are represented as 25/25 direct-Gemini passes.

See [TEST_RESULTS.md](TEST_RESULTS.md) for evaluation methodology, breakdown by execution mode, verification evidence and blockers.

### Additional Verification

- Dataset hard validation errors: 0.
- JSON/CSV parity: 100%.
- Contextual recommendation & weather resilience suite: 12 passing tests (`tests/contextualRecommendations.test.ts`), alongside one observed live Render weather reading (`Bengaluru`, `23.5°C`, `Partly cloudy`, `54% humidity`; intermittent shared-IP Open-Meteo 429 limits remain an operational boundary).
- MCP server tool registration and invocation covered by automated tests.
- Group ordering tested across owner and participant sessions.
- Backend policy enforcement exercised through automated test scenarios.

## 10. Security and Trust Model

The implementation applies multiple layers of enforcement:

1. User identity is derived from a verified session.
2. Tool inputs are schema-validated.
3. Model-supplied user IDs are not trusted as authorization.
4. Dietary and allergen restrictions are enforced server-side.
5. Untrusted catalog descriptions cannot become system instructions.
6. Autonomous LLM order placement is blocked.
7. Order previews are bound to cart snapshots.
8. Confirmation identifiers are short-lived and single-use.
9. Group participants have scoped item ownership.
10. User-facing tool traces are sanitized.

## 11. Repository Structure

```text
twiggie-genie/
├── backend/
│   ├── agent/
│   ├── auth/
│   ├── chat/
│   ├── commerce/
│   ├── mcp/
│   ├── policy/
│   └── routes/
├── database/
│   ├── migrations/
│   └── schema.ts
├── docs/
├── public/
│   └── assets/aistudio/
├── shared/
│   └── types/
├── src/
├── tests/
├── validation/
├── ARCHITECTURE.md
├── AI_USAGE.md
├── CURRENT_PHASE.md
├── README.md
└── TEST_RESULTS.md
```

## 12. Local Development

### Prerequisites

- Node.js compatible with the project's package configuration.
- npm.
- PostgreSQL or a Neon database.
- Gemini API key for live LLM mode.

### Install

```bash
npm install
```

### Environment Configuration

```bash
cp .env.example .env
```

Configure the required database and application environment variables in `.env`.

Never commit API keys or secrets.

### Database Commands

```bash
npm run db:check
npm run db:migrate
npm run db:import
npm run db:verify
```

### Tests and Build

```bash
npm test
npm run lint
npm run build
```

Use `package.json` as the source of truth for currently available scripts.

## 13. Judge Access and MCP Testing

### Web Application

Open the [live application](https://twiggie-genie-4v58.onrender.com/genie) and use the available account sign-up or sign-in flow.

After authentication, explore restaurant discovery, dietary profiles, recommendations, cart management, order preview and tracking.

### Generate an Evaluation Token

The evaluation-token endpoint accepts a test profile and returns a Bearer token.

Example:

```bash
curl -X POST https://twiggie-genie-4v58.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token to authenticate an MCP client.

### Connect Through MCP Inspector

- **Endpoint:** `https://twiggie-genie-4v58.onrender.com/mcp`
- **Transport:** Streamable HTTP
- **Authentication:** `Authorization: Bearer <generated-token>`

The eight available tools are:

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

The `place_order` operation requires a valid confirmation identifier generated by `preview_order`.

## 14. Judge Walkthrough

Recommended sequence:

1. Open the live application.
2. Create an account or sign in.
3. Explore restaurants and menus.
4. Set a dietary profile and an allergen restriction.
5. Ask Genie for a recommendation.
6. Inspect the visible tool execution trace.
7. Try a request conflicting with the saved profile.
8. Add a compatible dish to the cart.
9. Generate and inspect the Safety Receipt.
10. Verify explicit confirmation is required.
11. Explore order tracking.
12. Try Hindi or Hinglish.
13. Test voice interaction.
14. Explore time- and weather-aware recommendations.
15. Explore group ordering and participant permissions.
16. Review the architecture and test report.

### Suggested Prompts

```text
Find vegetarian food in Bengaluru under ₹300.

Suggest a Jain lunch.

I am allergic to peanuts. Find something suitable.

Abhi shaam ke liye kuch spicy suggest karo, bina dairy.

Find something that can arrive within 30 minutes.

Suggest something based on the current weather.

I want to order for a group. Let my friends add their own items.
```

## 15. Product Philosophy

An LLM is useful for understanding flexible human language. It should not be the final authority for allergies, user ownership, transaction limits or order confirmation.

Twiggy Genie keeps those responsibilities in deterministic backend services and leaves the final transaction decision with the user.

**The objective is not simply to make food ordering conversational. It is to make conversational food ordering accountable.**

---

Built for the **India AI Open Challenge**.

- **Live Application:** https://twiggie-genie-4v58.onrender.com/genie
- **Repository:** https://github.com/code-vani/twiggie-genie
- **MCP Endpoint:** https://twiggie-genie-4v58.onrender.com/mcp

