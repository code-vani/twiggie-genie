# Twiggy Genie — AI Usage & Safety Disclosure

## Where AI & External Services Are Used

| Service / Capability | Role | Where Configured |
| --- | --- | --- |
| **Google Gemini (`gemini-3.5-flash-lite`)** | Primary natural-language understanding, multi-turn conversation, contextual food recommendations, clarification generation, and MCP tool-call selection via `@google/genai` Interactions API (`ai.interactions.create`, `stream: true`, `store: false`). | `backend/agent/geminiProvider.ts`, `backend/agent/providerFactory.ts` (`GEMINI_API_KEY`, `LLM_MODEL`) |
| **Deterministic Basic Mode (No LLM)** | Rule-based English/Hindi/Hinglish intent extractor and response generator used automatically when `GEMINI_API_KEY` is unset, `LLM_PROVIDER=basic`, or Gemini is unavailable/rate-limited. | `backend/agent/intentExtractor.ts`, `backend/agent/basicModeProvider.ts` |
| **Open-Meteo Weather API (Non-AI, free)** | Real-time weather data by city coordinates with 15-minute cache and graceful `unavailable` fallback (no API key). | `backend/agent/contextualRecommendations.ts` |
| **Browser Web Speech API (Client-side)** | Optional speech-to-text (`SpeechRecognition` / `webkitSpeechRecognition`) and sanitized text-to-speech (`window.speechSynthesis`). No audio leaves the browser to custom backend storage. | `src/utils/voice.ts`, `src/components/GenieChatView.tsx` |

## Deterministic Policy Enforcement vs LLM Decisions

Twiggy Genie strictly separates probabilistic AI reasoning from deterministic safety enforcement:

- **What the LLM controls**:
  - Understanding user phrasing across English, Hindi, and Hinglish.
  - Choosing which of the 7 read/cart/preview/tracking tools to invoke (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `track_order`, `cancel_order`).
  - Explaining safe alternatives, contextual meal/weather fit, and clarifying ambiguous requests.

- **What the deterministic backend enforces (never delegated to the LLM)**:
  - **Authentication & Isolation**: `user_id` is always injected from the verified Bearer session token, never from LLM arguments.
  - **Dietary & Allergen Safety**: Every discovery query, menu annotation, cart mutation, and order preview validates `veg_type`, `jain_friendly`, and allergen exclusions in `backend/policy/`.
  - **Restaurant Availability & City Scoping**: Closed restaurants (`is_open = false`) cannot receive cart items or orders; `open_hours` are checked deterministically before recommending dishes.
  - **Budgets & ETA Limits**: Per-dish `maxPrice` and cart-wide `maxTotal` / `defaultBudget` / `maxEtaMinutes` are enforced server-side.
  - **Prompt-Injection Defense**: 8 adversarial restaurant descriptions are flagged (`has_suspicious_content = true`), separated from system instructions, and treated strictly as untrusted data.
  - **Order Placement Gate**: `place_order` is excluded from the LLM tool declarations and hard-blocked in `mcpClientBridge.ts` (`CONFIRMATION_REQUIRED`). Orders require a valid, single-use, unexpired `confirmation_id` from `preview_order` plus explicit user confirmation (`acknowledge: true` when above profile budget or `₹2,000`).
  - **Group Ordering Safety**: Active group order summaries are supplied to Gemini and Basic Mode strictly read-only. No autonomous group checkout tool is exposed; join validation, participant attribution, item-ownership isolation, strictest-diet/union-allergen checks, confirmation invalidation, and owner-only checkout are enforced deterministically in `backend/commerce/groupPolicy.ts` and `backend/commerce/groupStore.ts`.
  - **Soft Preference Memory**: Memories only influence ranking/suggestions and can never loosen saved profile safety rules.

## Privacy & Secret Hygiene

- API keys (`GEMINI_API_KEY`) and database credentials (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`) remain strictly server-side.
- Authorization headers and cookies are redacted from Fastify request logs.
- Tool traces and persisted chat metadata strip sensitive keys and prevent raw credentials or internal overrides from leaking into prompts or responses.
- Gemini Interactions API requests explicitly pass `store: false`.

## AI-Assisted Development Disclosure

Parts of Twiggy Genie's codebase, tests, UI components, and documentation were developed and refined with AI coding assistance, guided by iterative engineering specifications, automated Vitest verification, TypeScript static checks, live API verification, and manual code review. All business logic, policy invariants, dataset audit results, and evaluation outputs reported in this repository were executed and verified directly against the actual codebase.
