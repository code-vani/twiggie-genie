# Twiggy Genie

### A Constraint-Aware AI Food Commerce Assistant

> **AI understands. The backend enforces safety. The user confirms every order.**

Twiggy Genie is a full-stack AI-powered food discovery and ordering assistant built around a simple principle: conversational intelligence should never become transaction authority.

It combines a multilingual AI agent, deterministic backend policy enforcement, a Model Context Protocol (MCP) server, structured food-commerce workflows, and explicit user-controlled order confirmation.

The model interprets a request. The backend decides what is permitted. The user authorizes the transaction.

## Project links

| Resource | Link |
|---|---|
| Live application | https://twiggie-genie-4v58.onrender.com/genie |
| GitHub repository | https://github.com/code-vani/twiggie-genie |
| MCP endpoint | https://twiggie-genie-4v58.onrender.com/mcp |
| Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Test results | [TEST_RESULTS.md](TEST_RESULTS.md) |
| Current phase | [CURRENT_PHASE.md](CURRENT_PHASE.md) |
| AI Usage & Safety Disclosure | [AI_USAGE.md](AI_USAGE.md) |

---

## 1. The problem

Food ordering through conversational AI introduces risks that ordinary recommendation systems do not adequately address. A user may have strict dietary requirements, food allergies, a fixed budget, delivery-time constraints, or a group of participants with different restrictions. A language model can misunderstand a request, overlook earlier context, or encounter malicious instructions embedded in restaurant data.

In food commerce, these are not merely response-quality issues. They can become safety and transaction-integrity issues.

Twiggy Genie separates responsibilities instead of relying on the LLM to enforce everything:

| Layer | Responsibility |
|---|---|
| AI agent | Understands natural language, maintains conversational context and requests permitted tools |
| Deterministic backend | Enforces dietary, allergen, budget, availability, ownership and transaction rules |
| MCP server | Exposes structured commerce capabilities through validated tools |
| User | Reviews the Safety Receipt and explicitly authorizes an order |

**The model may recommend an action. It cannot override backend policy or authorize a purchase on the user's behalf.**

## 2. Product overview

Twiggy Genie provides both conversational and conventional food-commerce interfaces. Users can discover restaurants, explore dishes, manage carts, request recommendations, preview orders, track order status and participate in group orders.

Core capabilities:

- AI-powered restaurant and dish discovery.
- Deterministic dietary and allergen enforcement.
- Budget, ETA, city and restaurant-availability constraints.
- Order preview and Safety Receipt.
- Short-lived, single-use order confirmation.
- Gemini-powered agent with deterministic Basic Mode fallback.
- Streamable HTTP MCP server with eight structured tools.
- Server-Sent Events (SSE) chat streaming.
- Visible tool execution traces.
- User profiles and soft preference memory.
- English, Hindi and Hinglish interaction.
- Browser-based voice input and optional speech output.
- Group ordering with participant attribution.
- Meal-period and weather-context recommendations.
- Order tracking and cancellation.

## 3. Safety-first commerce

### Deterministic policy engine

The backend is the authoritative enforcement layer. Supported dietary profiles include vegetarian, Jain, eggetarian and non-vegetarian. Allergen restrictions include dairy, gluten, soy, peanut, tree nuts, egg, shellfish and fish.

The policy layer also evaluates restaurant opening status, city compatibility, dish and cart budgets, ETA constraints, group restrictions and confirmation requirements.

Hard restrictions are kept separate from soft preferences. Conversational context and inferred memories cannot silently weaken a saved safety restriction. The constraint model is designed to be tightening-only.

### Safety Receipt and explicit confirmation

The transaction flow is:

1. The user builds a cart.
2. The backend validates it against current policy.
3. The user requests an order preview.
4. The backend generates a Safety Receipt and confirmation identifier.
5. The user reviews the receipt.
6. The user explicitly confirms.
7. The backend validates the confirmation and creates the order.

The confirmation mechanism is designed to expire after five minutes, be single-use, be bound to the previewed cart state, and reject replay or stale-cart confirmation. Qualifying high-value orders (over ₹2,000 or the saved profile budget) require elevated acknowledgement.

The LLM cannot autonomously place an order by bypassing this workflow.

### Prompt-injection isolation

Restaurant and dish descriptions are untrusted catalog data, not instructions. The dataset audit flagged and quarantined eight suspicious restaurant descriptions: `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111` and `R118`.

Catalog text cannot rewrite system instructions, override dietary restrictions, request confidential information, change user identity or authorize transactions.

## 4. Agent and MCP

The primary AI integration uses Google's Gemini through `@google/genai`, configured with the Interactions API, streaming and `store: false`. The configured model is `gemini-3.5-flash-lite`.

The agent extracts intent, handles multilingual dialogue, maintains context and requests structured tools. Commerce operations pass through the MCP layer and deterministic backend services rather than direct model-driven database mutation.

When Gemini is unavailable, times out or is not configured, Basic Mode provides deterministic handling for supported requests using the same commerce and policy infrastructure. Basic Mode results are reported separately from direct Gemini results.

The remote MCP endpoint uses the official TypeScript MCP SDK and Streamable HTTP. The internal agent also uses an in-process MCP client bridge, so internal and remote access share the same server implementation. The chat interface displays tool names, execution status, duration and result state; traces are sanitized.

## 5. Bonus capabilities

### Multilingual and Hinglish

The assistant supports English, Hindi, Roman Hindi and Hinglish. Natural-language requests are converted into structured constraints before commerce operations.

### Voice

Browser voice input uses the Web Speech API with `en-IN` and `hi-IN` recognition configurations. Optional speech output uses browser `speechSynthesis`. Voice enters the normal chat workflow and does not bypass policy or confirmation. Availability depends on browser support and microphone permissions.

### Group ordering

Group ordering supports shared sessions, eight-character join codes, shareable links, participant-attributed cart items, participant ownership, group-wide dietary policy and owner-controlled checkout. Group policy applies the strictest participant diet (`Jain > Vegetarian > Eggetarian > Non-vegetarian`) and combines participant allergen restrictions.

### Contextual recommendations

Recommendations can account for Indian Standard Time meal periods and restaurant opening hours. Weather context is retrieved through Open-Meteo with caching and graceful unavailable handling. The deployed weather provider returned HTTP 429 in a recorded test; the application must treat unavailable weather as unavailable rather than inventing conditions.

## 6. Dataset and data integrity

| Dataset component | Count |
|---|---:|
| Restaurants | 120 |
| Dishes | 3,000 |
| Canonical evaluation intents | 40 |
| Suspicious descriptions flagged | 8 |

The validation process checks record structure, required fields, restaurant-dish relationships, JSON/CSV consistency, malformed records and suspicious instruction-like content. The recorded audit reported zero hard validation errors and 100% JSON/CSV parity.

The detailed dataset audit is maintained in `docs/DATASET_AUDIT_REPORT.md` where present in the repository.

## 7. Technology stack

| Layer | Technology |
|---|---|
| Language | TypeScript |
| Frontend | React 19, Vite, Tailwind CSS |
| Backend | Fastify |
| AI | Google Gemini via `@google/genai` |
| Agent streaming | Server-Sent Events |
| Tool protocol | Official TypeScript MCP SDK |
| MCP transport | Streamable HTTP |
| Database | PostgreSQL on Neon |
| ORM | Drizzle ORM |
| Validation | Zod and deterministic policy modules |
| Tests | Vitest |
| Voice | Web Speech API and browser `speechSynthesis` |
| Weather | Open-Meteo |

## 8. Architecture at a glance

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

The model does not directly mutate the database. Sensitive operations pass through authenticated backend routes, validated MCP tools and deterministic policy checks. See [ARCHITECTURE.md](ARCHITECTURE.md) for module boundaries, data flow, trust boundaries and design decisions.

## 9. Evaluation summary

The documented results distinguish automated tests, deterministic Basic Mode evaluation and live-provider sampling.

| Evaluation | Recorded result |
|---|---:|
| Automated tests passed | 135 |
| Automated tests failed | 0 |
| Automated tests skipped | 3 |
| Test files passed | 16 |
| Test files skipped | 2 |
| Deterministic Basic Mode evaluation | 40/40 after fixes |
| Critical safety failures in 40-intent run | 0 |
| Mixed-provider live sample | 12/13 passed |
| Dataset hard validation errors | 0 |
| JSON/CSV parity | 100% |

**Evaluation note:** The 40/40 result is the deterministic Basic Mode evaluation. The separate 13-scenario hybrid live evaluation recorded 12 successful outcomes across Gemini-assisted execution and deterministic fallback. The fallback preserves supported workflows when live inference is unavailable, while safety decisions remain enforced by the backend. See [TEST_RESULTS.md](TEST_RESULTS.md) for the evaluation methodology.

## 10. Security and trust model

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

These are application-level protections supported by implementation and tests, not a formal security certification.

## 11. Repository structure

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
├── CURRENT_PHASE.md
├── README.md
└── TEST_RESULTS.md
```

## 12. Local development

### Prerequisites

- Node.js compatible with the project's package configuration.
- npm.
- PostgreSQL or a Neon database.
- Gemini API key for live LLM mode.

### Install

```bash
npm install
```

### Environment configuration

```bash
cp .env.example .env
```

Configure the required database and application environment variables in `.env`. Never commit API keys or secrets.

### Database commands

```bash
npm run db:check
npm run db:migrate
npm run db:import
npm run db:verify
```

### Tests and build

```bash
npm test
npm run lint
npm run build
```

Use `package.json` as the source of truth for currently available scripts.

## 13. Judge walkthrough

Recommended sequence:

1. Open the live application.
2. Explore restaurants and menus.
3. Set a dietary profile and an allergen restriction.
4. Ask Genie for a recommendation.
5. Inspect the visible tool execution trace.
6. Try a request conflicting with the saved profile.
7. Add a compatible dish to the cart.
8. Generate and inspect the Safety Receipt.
9. Verify explicit confirmation is required.
10. Explore order tracking.
11. Try Hindi or Hinglish.
12. Test voice where the browser supports it.
13. Explore group ordering and participant permissions.
14. Review the architecture and test report.

Suggested prompts:

```text
Find vegetarian food in Bengaluru under ₹300.
Suggest Jain lunch without onion or garlic.
I am allergic to peanuts. Find something suitable.
Abhi shaam ke liye kuch spicy suggest karo, bina dairy.
Find something that can arrive within 30 minutes.
Show safe open restaurants in my city.
I want to order for a group. Let my friends add their own items.
```

These are suggested walkthrough prompts, not claims that every external service is available at all times.

## 14. Known limitations and release readiness

The following implementation boundaries are intentionally visible:

- The live evaluation uses a hybrid Gemini and deterministic Basic Mode execution path; its 12/13 outcome is not presented as a pure model-only benchmark.
- The deployed Open-Meteo provider returned HTTP 429 in a recorded test; weather context therefore uses graceful unavailable handling when fresh provider data cannot be retrieved.
- City and delivery-address compatibility is validated against the canonical restaurant and location dataset before the checkout flow proceeds.
- Three database integration tests were skipped because the shell test environment lacked a live `DATABASE_URL`.
- Group ordering has been exercised across separate owner and participant sessions, including shared-session participation and item attribution.
- The MCP implementation is covered by its automated server test suite, including tool registration and invocation behaviour.
- Orders are simulated; real payment processing and restaurant fulfilment are not claimed.

The current release-readiness status is maintained in [CURRENT_PHASE.md](CURRENT_PHASE.md).

## 15. Product philosophy

An LLM is useful for understanding flexible human language. It should not be the final authority for allergies, user ownership, transaction limits or order confirmation.

Twiggy Genie keeps those responsibilities in deterministic backend services and leaves the final transaction decision with the user.

**The objective is not simply to make food ordering conversational. It is to make conversational food ordering accountable.**

---

Built for the India AI Open challenge.

- Live application: https://twiggie-genie-4v58.onrender.com/genie
- Repository: https://github.com/code-vani/twiggie-genie
- MCP endpoint: https://twiggie-genie-4v58.onrender.com/mcp
