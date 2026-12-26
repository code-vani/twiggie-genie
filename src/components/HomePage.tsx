import { useState, type FormEvent, type MouseEvent } from 'react';
import {
  ArrowRight,
  Clock,
  CloudSun,
  Compass,
  FileCheck2,
  Lock,
  Mic,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  Wrench,
} from 'lucide-react';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type { DiscoveredRestaurantDTO } from '../../shared/types/commerce.ts';
import { GENERATED_MEDIA, resolveCuisineArtwork } from '../utils/mediaAssets.ts';
import type { AppRoute } from '../utils/routing.ts';

interface HomePageProps {
  isAuthenticated: boolean;
  userProfile: UserProfileDTO | null;
  personalizedRestaurants: DiscoveredRestaurantDTO[];
  onStartGenieWithPrompt: (prompt: string) => void;
  onNavigate: (route: AppRoute) => void;
  onSelectRestaurant: (restaurantId: string) => void;
}

const FEATURED_COLLECTIONS = [
  {
    title: 'South Indian Heritage',
    subtitle: 'Crisp heirloom dosas, filter coffee & coconut chutneys',
    image: GENERATED_MEDIA.southIndian,
    prompt: 'Show open South Indian restaurants under ₹400',
  },
  {
    title: 'Saffron Biryani Houses',
    subtitle: 'Slow-cooked dum biryanis with aromatic spices',
    image: GENERATED_MEDIA.biryaniBowl,
    prompt: 'Find top-rated biryani under 40 minutes',
  },
  {
    title: 'Artisanal Wood-Fired',
    subtitle: 'Blistered Neapolitan crusts & heirloom basil',
    image: GENERATED_MEDIA.artisanPizza,
    prompt: 'Recommend wood-fired pizza matching my diet',
  },
  {
    title: 'Velvet North Indian',
    subtitle: 'Slow-simmered gravies & blistered tandoori breads',
    image: GENERATED_MEDIA.northIndian,
    prompt: 'Paneer aur naan dikhao ₹500 ke andar',
  },
] as const;

const CAPABILITY_TILES = [
  {
    icon: ShieldCheck,
    title: 'Safety Shield',
    desc: 'Diet & allergen filters enforced server-side on every dish.',
    accent: 'from-[#6d28d9] to-[#a855f7]',
    action: 'route' as const,
    target: 'trust-lab' as AppRoute,
  },
  {
    icon: Mic,
    title: 'Voice + Hinglish',
    desc: 'Speak naturally in English, Hindi, or Hinglish.',
    accent: 'from-[#a21caf] to-[#ec4899]',
    action: 'prompt' as const,
    target: 'Paneer aur naan dikhao, peanut avoid karo',
  },
  {
    icon: Users,
    title: 'Group Ordering',
    desc: 'Shared invite rooms merging every guest’s safety rules.',
    accent: 'from-[#7e22ce] to-[#db2777]',
    action: 'route' as const,
    target: 'groups' as AppRoute,
  },
  {
    icon: CloudSun,
    title: 'Weather & Time Aware',
    desc: 'Tailored comfort cravings for your city’s live forecast.',
    accent: 'from-[#9333ea] to-[#f472b6]',
    action: 'prompt' as const,
    target: 'What should I eat right now?',
  },
  {
    icon: Wrench,
    title: 'Visible MCP Traces',
    desc: 'Inspect every tool call, latency, and policy outcome.',
    accent: 'from-[#5b21b6] to-[#9333ea]',
    action: 'prompt' as const,
    target: 'Show open restaurants in my city matching my diet',
  },
  {
    icon: FileCheck2,
    title: 'Safety Receipt Gate',
    desc: 'Single-use confirmation preview before any order places.',
    accent: 'from-[#be185d] to-[#f472b6]',
    action: 'route' as const,
    target: 'orders' as AppRoute,
  },
] as const;

export function HomePage({
  isAuthenticated,
  userProfile,
  personalizedRestaurants,
  onStartGenieWithPrompt,
  onNavigate,
  onSelectRestaurant,
}: HomePageProps) {
  const [heroPrompt, setHeroPrompt] = useState('');
  const [tilt, setTilt] = useState({ rx: 2, ry: -4 });

  function handlePromptSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = heroPrompt.trim();
    onStartGenieWithPrompt(
      trimmed || 'Show safe open restaurants in my city matching my dietary rules'
    );
  }

  function handleHeroMouseMove(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    setTilt({
      rx: Number((-y * 8).toFixed(2)),
      ry: Number((x * 9).toFixed(2)),
    });
  }

  function resetHeroTilt() {
    setTilt({ rx: 2, ry: -4 });
  }

  return (
    <div className="space-y-16 sm:space-y-20">
      {/* 1. Interactive 3D Purple-Pink Hero Stage */}
      <section className="relative overflow-hidden rounded-[2.25rem] tg-glass-strong p-6 sm:p-10 lg:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 right-6 h-80 w-80 rounded-full bg-gradient-to-br from-[#c084fc]/55 via-[#f472b6]/45 to-transparent blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-28 -left-16 h-80 w-80 rounded-full bg-gradient-to-tr from-[#e879f9]/40 via-[#fbcfe8]/50 to-transparent blur-3xl"
        />

        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-8 items-center">
          <div className="lg:col-span-7 space-y-6">
            <p className="text-xs font-bold uppercase tracking-[0.22em] bg-gradient-to-r from-[#6d28d9] via-[#a21caf] to-[#db2777] bg-clip-text text-transparent">
              English · Hindi · Hinglish · Policy-Verified Commerce
            </p>

            <h1 className="text-4xl sm:text-5xl lg:text-[3.55rem] font-extrabold tracking-tight text-[#251234] leading-[1.07]">
              Dining guided by{' '}
              <span className="font-editorial italic font-semibold bg-gradient-to-r from-[#7e22ce] via-[#c026d3] to-[#ec4899] bg-clip-text text-transparent">
                culinary magic
              </span>
              , sealed by deterministic safety.
            </h1>

            <p className="text-base sm:text-lg text-[#56386e] max-w-xl leading-relaxed">
              Ask Twiggy Genie naturally—set a budget, exclude allergens in Hinglish, order together with friends, or keep it strictly Jain. Every dish is verified server-side before a Safety Receipt is ever created.
            </p>

            {/* Glowing AI Prompt Bar */}
            <form
              onSubmit={handlePromptSubmit}
              className="relative rounded-2xl bg-white/95 p-2 shadow-[0_20px_54px_-18px_rgba(147,51,234,0.42)] ring-1 ring-[#e2c6f5] focus-within:ring-2 focus-within:ring-[#a855f7] transition-all"
            >
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="flex flex-1 items-center gap-3 px-3 py-2 min-w-0">
                  <Sparkles className="h-5 w-5 text-[#c026d3] shrink-0" />
                  <input
                    type="text"
                    value={heroPrompt}
                    onChange={(e) => setHeroPrompt(e.target.value)}
                    placeholder="Try: 'Jain masala dosa under ₹350' or 'dairy avoid karo'"
                    aria-label="Ask Twiggy Genie what you are craving"
                    className="w-full min-w-0 bg-transparent text-sm sm:text-base text-[#251234] placeholder:text-[#9673b0] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-6 py-3.5 text-sm font-semibold text-white shadow-md shadow-[#9333ea]/30 hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>Ask Genie</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </form>

            {/* Primary CTAs */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onStartGenieWithPrompt('Show open restaurants in my city matching my diet')}
                className="inline-flex items-center gap-2 rounded-xl bg-[#251234] px-5 py-3 text-sm font-semibold text-white shadow-md shadow-[#251234]/20 hover:bg-[#3d1c56] transition-colors cursor-pointer"
              >
                <Sparkles className="h-4 w-4 text-[#f9a8d4]" />
                {isAuthenticated ? 'Open Genie Studio' : 'Start Ordering'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('explore')}
                className="inline-flex items-center gap-2 rounded-xl border border-[#dec0f2] bg-white/90 px-5 py-3 text-sm font-semibold text-[#251234] hover:bg-white hover:border-[#c084fc] transition-colors cursor-pointer"
              >
                <Compass className="h-4 w-4 text-[#9333ea]" />
                Explore Discovery
              </button>
              <button
                type="button"
                onClick={() => onNavigate('groups')}
                className="inline-flex items-center gap-2 rounded-xl border border-[#f5cbe3] bg-[#fff5fa]/90 px-5 py-3 text-sm font-semibold text-[#86198f] hover:bg-white transition-colors cursor-pointer"
              >
                <Users className="h-4 w-4 text-[#db2777]" />
                Group Order
              </button>
            </div>
          </div>

          {/* Right: Interactive Mouse-Tilt 3D Showcase */}
          <div
            className="lg:col-span-5 tg-perspective"
            onMouseMove={handleHeroMouseMove}
            onMouseLeave={resetHeroTilt}
          >
            <div
              className="relative tg-hero-stage"
              style={{
                transform: `perspective(1400px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
              }}
            >
              {/* Soft backlight glow */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-4 rounded-[2.2rem] bg-gradient-to-br from-[#a855f7]/35 via-[#ec4899]/30 to-[#c084fc]/25 blur-2xl"
              />

              <div className="relative overflow-hidden rounded-[1.85rem] border border-white/85 shadow-[0_34px_72px_-24px_rgba(91,33,182,0.45)] bg-[#f5e7ff]">
                <img
                  src={GENERATED_MEDIA.heroFeast}
                  alt="Artisanal biryani, masala dosa, and curated bowls plated on luminous stone"
                  className="aspect-[16/10] lg:aspect-[4/3] w-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#251234]/55 via-[#581c87]/18 to-transparent" />
              </div>

              {/* Floating Glass Mini-Card: Safety Receipt */}
              <div className="tg-float-slow hidden sm:flex items-center gap-3 rounded-2xl tg-glass-strong px-4 py-3 absolute -bottom-5 -left-6 max-w-[260px]">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#7e22ce] to-[#ec4899] text-white shrink-0 shadow-sm">
                  <FileCheck2 className="h-5 w-5" />
                </span>
                <div>
                  <span className="block text-xs font-bold text-[#251234]">
                    Safety Receipt Sealed
                  </span>
                  <span className="block text-[11px] text-[#5a3c73]">
                    Diet & allergens verified before checkout
                  </span>
                </div>
              </div>

              {/* Floating Glass Mini-Card: Zero-Bypass Guardrails */}
              <div className="tg-float-gentle hidden sm:flex items-center gap-2 rounded-2xl tg-glass-strong px-3.5 py-2 absolute -top-4 -right-3">
                <ShieldCheck className="h-4 w-4 text-[#db2777]" />
                <span className="text-xs font-bold text-[#251234]">
                  Zero-Bypass Guardrails
                </span>
              </div>

              {/* Floating Glass Mini-Card: Group Dining */}
              <div className="tg-float-3d-c hidden md:flex items-center gap-2 rounded-2xl tg-glass-strong px-3.5 py-2 absolute top-[38%] -left-5">
                <CloudSun className="h-4 w-4 text-[#7e22ce]" />
                <span className="text-[11px] font-semibold text-[#3d1c56]">
                  Live Weather Context
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Interactive Capability Bento Strip */}
      <section className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#a21caf]">
              Live Platform Capabilities
            </p>
            <h2 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-[#251234]">
              Built for Fast Cravings & Strict Safety
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 tg-perspective">
          {CAPABILITY_TILES.map((tile) => {
            const Icon = tile.icon;
            return (
              <button
                key={tile.title}
                type="button"
                onClick={() => {
                  if (tile.action === 'route') {
                    onNavigate(tile.target);
                  } else {
                    onStartGenieWithPrompt(tile.target);
                  }
                }}
                className="group text-left rounded-3xl tg-glass tg-card-3d p-5 flex items-start gap-4 cursor-pointer"
              >
                <span
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br ${tile.accent} text-white shadow-md shadow-[#9333ea]/20`}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[15px] font-bold text-[#251234] group-hover:text-[#7e22ce] transition-colors">
                      {tile.title}
                    </h3>
                    <ArrowRight className="h-3.5 w-3.5 text-[#a21caf] opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all shrink-0" />
                  </div>
                  <p className="text-xs text-[#5a3c73] leading-relaxed">{tile.desc}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Featured Cuisines & Discovery Preview */}
      <section className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#a21caf]">
              Curated Discovery
            </p>
            <h2 className="mt-1.5 text-2xl sm:text-3xl font-bold tracking-tight text-[#251234]">
              Dreamy Flavors, Filtered for Your Table
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('explore')}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#7e22ce] hover:text-[#be185d] cursor-pointer"
          >
            Browse live directory
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 tg-perspective">
          {FEATURED_COLLECTIONS.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onStartGenieWithPrompt(item.prompt)}
              className="group text-left rounded-3xl tg-glass tg-card-3d overflow-hidden flex flex-col cursor-pointer"
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-[#f2e2fc]">
                <img
                  src={item.image}
                  alt={item.title}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between space-y-3">
                <div>
                  <h3 className="text-base font-bold text-[#251234] group-hover:text-[#7e22ce] transition-colors">
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs text-[#5a3c73] leading-relaxed">
                    {item.subtitle}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#be185d]">
                  Ask Genie
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Personalized Food Discovery (Authenticated Real Data Only) */}
      {isAuthenticated && userProfile && personalizedRestaurants.length > 0 && (
        <section className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#a21caf]">
                Tailored for {userProfile.name.split(' ')[0]} · {userProfile.city}
              </p>
              <h2 className="mt-1.5 text-2xl sm:text-3xl font-bold tracking-tight text-[#251234]">
                Verified Kitchens Ready for Your {userProfile.diet.toUpperCase()} Profile
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('explore')}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#7e22ce] hover:text-[#be185d] cursor-pointer"
            >
              View all in {userProfile.city}
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 tg-perspective">
            {personalizedRestaurants.slice(0, 3).map((restaurant) => (
              <div
                key={restaurant.id}
                className="rounded-3xl tg-glass tg-card-3d overflow-hidden flex flex-col justify-between"
              >
                <div className="aspect-[4/3] w-full overflow-hidden relative bg-[#f2e2fc]">
                  <img
                    src={resolveCuisineArtwork(restaurant.cuisine)}
                    alt={`${restaurant.name} — ${restaurant.cuisine}`}
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute top-3 right-3 rounded-xl bg-white/95 backdrop-blur-md px-2.5 py-1 text-xs font-bold text-[#251234] inline-flex items-center gap-1 shadow-sm">
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                    <span className="tabular-nums">{restaurant.rating.toFixed(1)}</span>
                  </div>
                </div>
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#a21caf]">
                      {restaurant.cuisine} · {restaurant.city}
                    </p>
                    <h3 className="mt-1 text-lg font-bold text-[#251234]">
                      {restaurant.name}
                    </h3>
                    <p className="mt-1 text-xs text-[#5a3c73]">
                      {restaurant.matchingDishCount} safe matching dish
                      {restaurant.matchingDishCount === 1 ? '' : 'es'}
                    </p>
                  </div>
                  <div className="flex items-center justify-between pt-3 border-t border-[#ebd6f7]">
                    <span className="inline-flex items-center gap-1 text-xs text-[#5a3c73] tabular-nums">
                      <Clock className="h-3.5 w-3.5 text-[#9333ea]" />~
                      {restaurant.estimatedEtaMinutes} min
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectRestaurant(restaurant.id)}
                      className="rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-4 py-2 text-xs font-semibold text-white hover:opacity-95 transition-opacity cursor-pointer"
                    >
                      Inspect Menu
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. How Twiggy Genie Works + Trust Highlights */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-7 rounded-[2rem] tg-glass p-7 sm:p-10 space-y-7">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#a21caf]">
              How It Works
            </p>
            <h2 className="mt-1.5 text-2xl sm:text-3xl font-bold tracking-tight text-[#251234]">
              Three Steps from Craving to Safety Receipt
            </h2>
          </div>

          <div className="space-y-6">
            <div className="flex items-start gap-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6d28d9] to-[#a855f7] text-sm font-bold text-white shadow-md shadow-[#7e22ce]/20">
                01
              </span>
              <div>
                <h3 className="text-base font-bold text-[#251234]">
                  Speak Naturally in English, Hindi, or Hinglish
                </h3>
                <p className="mt-1 text-sm text-[#5a3c73] leading-relaxed">
                  Combine cravings, budget limits, ETA expectations, and temporary allergen exclusions in one fluid conversation—with collapsible MCP tool execution traces on every step.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#a21caf] to-[#ec4899] text-sm font-bold text-white shadow-md shadow-[#db2777]/20">
                02
              </span>
              <div>
                <h3 className="text-base font-bold text-[#251234]">
                  Server-Enforced Diet & Allergen Guardrails
                </h3>
                <p className="mt-1 text-sm text-[#5a3c73] leading-relaxed">
                  Profile diets (Veg, Jain, Eggetarian, Non-Veg) and declared allergens remain immutable boundaries enforced directly by the commerce policy engine, never bypassed by prompts.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4c1d95] to-[#be185d] text-sm font-bold text-white shadow-md shadow-[#4c1d95]/20">
                03
              </span>
              <div>
                <h3 className="text-base font-bold text-[#251234]">
                  Explicit Single-Use Safety Receipt Confirmation
                </h3>
                <p className="mt-1 text-sm text-[#5a3c73] leading-relaxed">
                  Before any order is placed, review the exact allergen audit, missing-metadata warnings, pricing, and ETA disclaimer—and confirm intentionally.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Trust & Safety Showcase Card */}
        <div className="lg:col-span-5 rounded-[2rem] tg-glass-dark text-white p-7 sm:p-10 flex flex-col justify-between space-y-6">
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <img
                src={GENERATED_MEDIA.trustEmblem}
                alt="Sculpted glass culinary safety seal"
                className="h-16 w-16 rounded-2xl object-cover border border-white/25 shrink-0 shadow-lg"
              />
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#f9a8d4]">
                  Trust Architecture
                </p>
                <h3 className="text-xl font-bold text-white">
                  Zero Silent Substitutions
                </h3>
              </div>
            </div>

            <p className="text-sm text-[#f3e8ff] leading-relaxed">
              Restaurant descriptions with suspicious prompt-injection text are quarantined from policy decisions. Missing allergen metadata and fish-allergy limitations are surfaced explicitly on every menu and Safety Receipt.
            </p>

            <div className="space-y-2.5 text-xs text-[#fae8ff]">
              <div className="flex items-center gap-2.5">
                <Lock className="h-4 w-4 text-[#f9a8d4] shrink-0" />
                <span>In-memory bearer session tokens (no persistent localStorage secrets)</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 text-[#f9a8d4] shrink-0" />
                <span>Single-use confirmation IDs prevent duplicate or blind checkout</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('trust-lab')}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-white/15 border border-white/25 px-5 py-3 text-sm font-semibold text-white hover:bg-white/25 transition-colors cursor-pointer"
          >
            Inspect Trust Lab
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </section>
    </div>
  );
}
