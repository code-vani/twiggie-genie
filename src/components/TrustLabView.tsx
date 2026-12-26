import {
  FileCheck2,
  Layers,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type { CartDTO, RestaurantDiscoveryResponse } from '../../shared/types/commerce.ts';
import { GENERATED_MEDIA } from '../utils/mediaAssets.ts';

interface TrustLabViewProps {
  isAuthenticated: boolean;
  userProfile: UserProfileDTO | null;
  cart: CartDTO | null;
  discovery: RestaurantDiscoveryResponse | null;
  onGoExplore: () => void;
  onGoGenie: () => void;
}

const POLICY_STAGES = [
  {
    step: '01 · city',
    detail: 'Matches restaurants strictly within your active delivery city.',
  },
  {
    step: '02 · restaurant_open',
    detail: 'Blocks closed kitchens at search, cart mutation, and order preview boundaries.',
  },
  {
    step: '03 · diet',
    detail: 'Enforces veg, jain, eggetarian, and nonveg rules across explicit dish IDs and conversational filters.',
  },
  {
    step: '04 · allergen',
    detail: 'Combines immutable profile allergens, declared conversational allergies, and temporary exclusions.',
  },
  {
    step: '05 · dish_cuisine_match',
    detail: 'Scores dish & cuisine relevance after safety filtering—never trading compliance for match score.',
  },
  {
    step: '06 · price',
    detail: 'Checks conversational budget caps and flags saved profile budgets or ₹2,000+ orders for explicit acknowledgement.',
  },
  {
    step: '07 · eta',
    detail: 'Computes prep + distance travel ETA with explicit estimate disclaimers.',
  },
] as const;

export function TrustLabView({
  isAuthenticated,
  userProfile,
  cart,
  discovery,
  onGoExplore,
  onGoGenie,
}: TrustLabViewProps) {
  return (
    <div className="mx-auto max-w-5xl space-y-8">
      {/* Header Banner */}
      <section className="rounded-[2rem] tg-glass-strong p-7 sm:p-10 grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
        <div className="md:col-span-8 space-y-4">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9c6b21]">
            Adversarial Safety & Explainability Architecture
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#2c1e35]">
            Trust Lab: Deterministic Backend Policy Enforcement
          </h1>
          <p className="text-sm text-[#5f4f6b] leading-relaxed">
            Twiggy Genie never trusts natural-language prompts or restaurant descriptions as authority for food safety. Every recommendation, cart mutation, and order confirmation passes through server-side evaluation stages with auditable MCP tool traces.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            {isAuthenticated ? (
              <>
                <button
                  type="button"
                  onClick={onGoGenie}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#2c1e35] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#432d52] cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#f0c87d]" />
                  Inspect Live MCP Traces in Genie
                </button>
                <button
                  type="button"
                  onClick={onGoExplore}
                  className="rounded-xl border border-[#dfcfe7] bg-white px-4 py-2.5 text-xs font-semibold text-[#2c1e35] hover:bg-[#faf5fc] cursor-pointer"
                >
                  Inspect Menu Rejection Reasons
                </button>
              </>
            ) : null}
          </div>
        </div>

        <div className="md:col-span-4 flex justify-center">
          <img
            src={GENERATED_MEDIA.trustEmblem}
            alt="Frosted glass and brushed champagne gold culinary safety seal"
            className="h-44 w-44 rounded-3xl object-cover border border-white/80 shadow-lg"
          />
        </div>
      </section>

      {/* Live Session Safety Inspection (Real Authenticated State Only) */}
      {isAuthenticated && userProfile && (
        <section className="rounded-3xl tg-glass p-6 sm:p-8 space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#6b3fa0]" />
            <h2 className="text-lg font-bold text-[#2c1e35]">
              Your Active Session Policy State
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="rounded-2xl border border-[#e7d8ee] bg-white/85 p-4 space-y-1.5">
              <span className="font-bold uppercase tracking-wider text-[10px] text-[#9c6b21]">
                Immutable Profile Guardrails
              </span>
              <p className="text-sm font-bold text-[#2c1e35] uppercase">{userProfile.diet}</p>
              <p className="text-[#5f4f6b]">
                City: {userProfile.city} · Allergens:{' '}
                {userProfile.allergens.length > 0 ? userProfile.allergens.join(', ') : 'None'}
              </p>
              <p className="text-[#5f4f6b]">
                Default budget:{' '}
                {userProfile.defaultBudget !== null ? `₹${userProfile.defaultBudget}` : 'No cap'}
              </p>
            </div>

            <div className="rounded-2xl border border-[#e7d8ee] bg-white/85 p-4 space-y-1.5">
              <span className="font-bold uppercase tracking-wider text-[10px] text-[#9c6b21]">
                Live Discovery Snapshot
              </span>
              {discovery ? (
                <>
                  <p className="text-sm font-bold text-[#2c1e35]">
                    {discovery.totalRestaurantsMatched} matching restaurant
                    {discovery.totalRestaurantsMatched === 1 ? '' : 's'}
                  </p>
                  <p className="text-[#5f4f6b]">
                    Excluded allergens:{' '}
                    {discovery.appliedFilters.excludedAllergens.length > 0
                      ? discovery.appliedFilters.excludedAllergens.join(', ')
                      : 'None'}
                  </p>
                  {discovery.allergenLimitations.length > 0 && (
                    <p className="text-amber-800">{discovery.allergenLimitations[0]}</p>
                  )}
                </>
              ) : (
                <p className="text-[#695676]">Open Explore to view live discovery evaluation.</p>
              )}
            </div>

            <div className="rounded-2xl border border-[#e7d8ee] bg-white/85 p-4 space-y-1.5">
              <span className="font-bold uppercase tracking-wider text-[10px] text-[#9c6b21]">
                Persisted Cart Constraints
              </span>
              {cart ? (
                <>
                  <p className="text-sm font-bold text-[#2c1e35]">
                    {cart.itemCount} item{cart.itemCount === 1 ? '' : 's'} (₹{cart.subtotal})
                  </p>
                  <p className="text-[#5f4f6b]">
                    Session max total:{' '}
                    {cart.constraints.maxTotal !== null ? `₹${cart.constraints.maxTotal}` : 'Unset'}
                  </p>
                  <p className="text-[#5f4f6b]">
                    Session allergens:{' '}
                    {cart.constraints.excludeAllergens.length > 0
                      ? cart.constraints.excludeAllergens.join(', ')
                      : 'None'}
                  </p>
                </>
              ) : (
                <p className="text-[#695676]">Cart not loaded.</p>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 7-Stage Deterministic Policy Evaluation Order */}
      <section className="rounded-3xl tg-glass p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-2">
          <Layers className="h-5 w-5 text-[#6b3fa0]" />
          <h2 className="text-xl font-bold text-[#2c1e35]">
            7-Stage Server Evaluation Pipeline
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {POLICY_STAGES.map((stage) => (
            <div
              key={stage.step}
              className="rounded-2xl border border-[#e7d8ee] bg-white/85 p-4 space-y-1"
            >
              <span className="font-mono text-xs font-bold text-[#6b3fa0]">{stage.step}</span>
              <p className="text-xs text-[#5f4f6b] leading-relaxed">{stage.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Core Safeguards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="rounded-3xl tg-glass p-6 space-y-2.5">
          <ShieldAlert className="h-5 w-5 text-[#9c6b21]" />
          <h3 className="text-base font-bold text-[#2c1e35]">Prompt-Injection Quarantine</h3>
          <p className="text-xs text-[#5f4f6b] leading-relaxed">
            Suspicious instructions embedded inside restaurant descriptions are stripped and quarantined from LLM tool payloads and policy evaluation (`hasSuspiciousContent`).
          </p>
        </div>

        <div className="rounded-3xl tg-glass p-6 space-y-2.5">
          <Lock className="h-5 w-5 text-[#6b3fa0]" />
          <h3 className="text-base font-bold text-[#2c1e35]">Reset-Safe Allergy Provenance</h3>
          <p className="text-xs text-[#5f4f6b] leading-relaxed">
            Resetting conversational search filters clears soft budget or ETA caps, while profile diets and declared allergies remain active boundaries.
          </p>
        </div>

        <div className="rounded-3xl tg-glass p-6 space-y-2.5">
          <FileCheck2 className="h-5 w-5 text-emerald-700" />
          <h3 className="text-base font-bold text-[#2c1e35]">Single-Use Confirmation Hash</h3>
          <p className="text-xs text-[#5f4f6b] leading-relaxed">
            Every Safety Receipt binds to a cryptographic cart snapshot hash and single-use `confirmation_id`—preventing stale, tampered, or duplicate orders.
          </p>
        </div>
      </section>
    </div>
  );
}
