import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FilterX,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
} from 'lucide-react';
import type {
  MenuDishDTO,
  RestaurantDiscoveryResponse,
  RestaurantMenuResponse,
  WhyNothingMatchedRelaxation,
} from '../../shared/types/commerce.ts';
import type { RestaurantFilterParams } from '../api/apiClient.ts';
import { resolveCuisineArtwork } from '../utils/mediaAssets.ts';
import { CITIES } from './AuthForms.tsx';

interface ExploreViewProps {
  isAuthenticated: boolean;
  filters: RestaurantFilterParams;
  discovery: RestaurantDiscoveryResponse | null;
  discoveryLoading: boolean;
  selectedRestaurantId: string | null;
  restaurantMenu: RestaurantMenuResponse | null;
  menuLoading: boolean;
  addingDishId: string | null;
  onFiltersChange: (next: RestaurantFilterParams) => void;
  onSelectRestaurant: (restaurantId: string | null) => void;
  onAddToCart: (dishId: string) => void;
  onAskGenieAboutRestaurant: (restaurantName: string) => void;
  onGoLogin: () => void;
  onGoSignup: () => void;
}

export function ExploreView({
  isAuthenticated,
  filters,
  discovery,
  discoveryLoading,
  selectedRestaurantId,
  restaurantMenu,
  menuLoading,
  addingDishId,
  onFiltersChange,
  onSelectRestaurant,
  onAddToCart,
  onAskGenieAboutRestaurant,
  onGoLogin,
  onGoSignup,
}: ExploreViewProps) {
  const [showFiltersPanel, setShowFiltersPanel] = useState(true);

  if (!isAuthenticated) {
    return (
      <section className="mx-auto max-w-3xl rounded-[2rem] tg-glass-strong p-8 sm:p-12 text-center space-y-6">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#eddcfb] to-[#fae2ec] text-[#6b3fa0] shadow-sm">
          <Lock className="h-6 w-6" />
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9c6b21]">
            Personalized Policy Filtering
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-[#2c1e35]">
            Sign in to Explore Live Menus
          </h1>
          <p className="text-sm text-[#5f4f6b] max-w-xl mx-auto leading-relaxed">
            Every restaurant search and menu inspection runs against your saved dietary classification, allergen exclusions, and delivery coordinates on the server. Sign in or create an account to explore live safety-verified kitchens.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onGoLogin}
            className="rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-6 py-3 text-sm font-semibold text-white shadow-md cursor-pointer"
          >
            Sign In to Explore
          </button>
          <button
            type="button"
            onClick={onGoSignup}
            className="rounded-xl border border-[#decde4] bg-white px-6 py-3 text-sm font-semibold text-[#2c1e35] hover:bg-[#faf5fc] cursor-pointer"
          >
            Create Account
          </button>
        </div>
      </section>
    );
  }

  function applySuggestedRelaxation(relaxation: WhyNothingMatchedRelaxation) {
    switch (relaxation.field) {
      case 'max_price':
      case 'max_total':
        onFiltersChange({ ...filters, maxPrice: undefined });
        break;
      case 'max_eta':
        onFiltersChange({ ...filters, maxEta: undefined });
        break;
      case 'cuisine':
        onFiltersChange({ ...filters, cuisine: undefined });
        break;
      case 'query':
        onFiltersChange({ ...filters, query: undefined });
        break;
      case 'min_rating':
        onFiltersChange({ ...filters, minRating: undefined });
        break;
    }
  }

  function resetAllFilters() {
    onFiltersChange({
      city: filters.city,
      cuisine: undefined,
      query: undefined,
      maxPrice: undefined,
      minRating: undefined,
      maxEta: undefined,
      openOnly: undefined,
    });
  }

  const restaurants = discovery?.restaurants ?? [];

  return (
    <div className="space-y-8">
      {/* Header & Filter Toolbar */}
      <div className="rounded-3xl tg-glass p-6 sm:p-8 space-y-5">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9c6b21]">
              Policy-Filtered Directory
            </p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-[#2c1e35]">
              Explore Kitchens & Safety-Verified Menus
            </h1>
            {discovery && (
              <p className="mt-1 text-xs text-[#695676]">
                Active profile rules:{' '}
                <strong className="uppercase text-[#2c1e35]">
                  {discovery.appliedFilters.diet}
                </strong>
                {discovery.appliedFilters.excludedAllergens.length > 0
                  ? ` · Excluding ${discovery.appliedFilters.excludedAllergens.join(', ')}`
                  : ' · No declared allergens'}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowFiltersPanel((prev) => !prev)}
              className="rounded-xl border border-[#dfcfe7] bg-white/85 px-4 py-2 text-xs font-semibold text-[#2c1e35] hover:bg-white cursor-pointer"
            >
              {showFiltersPanel ? 'Hide Filters' : 'Show Filters'}
            </button>
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#dfcfe7] bg-white/85 px-4 py-2 text-xs font-semibold text-[#695676] hover:text-[#2c1e35] cursor-pointer"
            >
              <FilterX className="h-3.5 w-3.5" />
              Reset Filters
            </button>
          </div>
        </div>

        {showFiltersPanel && !selectedRestaurantId && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-2 border-t border-[#eadcf0]">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#736080] mb-1">
                City
              </label>
              <select
                value={filters.city ?? 'Bengaluru'}
                onChange={(e) => onFiltersChange({ ...filters, city: e.target.value })}
                className="w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3 py-2 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#736080] mb-1">
                Search Dish / Kitchen
              </label>
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-[#8d799b] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filters.query ?? ''}
                  onChange={(e) =>
                    onFiltersChange({ ...filters, query: e.target.value || undefined })
                  }
                  placeholder="Dosa, biryani..."
                  className="w-full rounded-xl border border-[#dfcfe7] bg-white/90 pl-8 pr-3 py-2 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#736080] mb-1">
                Cuisine
              </label>
              <input
                type="text"
                value={filters.cuisine ?? ''}
                onChange={(e) =>
                  onFiltersChange({ ...filters, cuisine: e.target.value || undefined })
                }
                placeholder="South Indian, Italian..."
                className="w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3 py-2 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#736080] mb-1">
                Max Dish Price (₹)
              </label>
              <input
                type="number"
                min={50}
                step={50}
                value={filters.maxPrice ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  onFiltersChange({
                    ...filters,
                    maxPrice: val === '' ? undefined : Number(val),
                  });
                }}
                placeholder="e.g. 400"
                className="w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3 py-2 text-sm tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#736080] mb-1">
                Max ETA (min) / Rating
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={10}
                  step={5}
                  value={filters.maxEta ?? ''}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    onFiltersChange({
                      ...filters,
                      maxEta: val === '' ? undefined : Number(val),
                    });
                  }}
                  placeholder="ETA"
                  aria-label="Maximum ETA minutes"
                  className="w-1/2 rounded-xl border border-[#dfcfe7] bg-white/90 px-2.5 py-2 text-sm tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
                />
                <input
                  type="number"
                  min={1}
                  max={5}
                  step={0.1}
                  value={filters.minRating ?? ''}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    onFiltersChange({
                      ...filters,
                      minRating: val === '' ? undefined : Number(val),
                    });
                  }}
                  placeholder="★ Min"
                  aria-label="Minimum rating"
                  className="w-1/2 rounded-xl border border-[#dfcfe7] bg-white/90 px-2.5 py-2 text-sm tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-end">
              <label className="w-full flex items-center justify-center gap-2 rounded-xl border border-[#dfcfe7] bg-white/90 px-3 py-2 text-xs font-semibold text-[#2c1e35] cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.openOnly ?? false}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      openOnly: e.target.checked ? true : undefined,
                    })
                  }
                  className="accent-[#6b3fa0]"
                />
                Open Kitchens Only
              </label>
            </div>
          </div>
        )}

        {discovery && discovery.allergenLimitations.length > 0 && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/85 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              {discovery.allergenLimitations.map((lim) => (
                <p key={lim}>{lim}</p>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Menu Detail vs Restaurant Grid */}
      {selectedRestaurantId ? (
        <div className="space-y-6">
          <button
            type="button"
            onClick={() => onSelectRestaurant(null)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#dfcfe7] bg-white/85 px-4 py-2 text-xs font-semibold text-[#2c1e35] hover:bg-white cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Restaurants
          </button>

          {menuLoading ? (
            <div className="rounded-3xl tg-glass p-12 text-center text-sm text-[#695676]">
              Inspecting kitchen catalog & verifying dish safety...
            </div>
          ) : restaurantMenu ? (
            <div className="space-y-6">
              {/* Restaurant Hero Banner */}
              <div className="rounded-3xl tg-glass-strong overflow-hidden grid grid-cols-1 md:grid-cols-12">
                <div className="md:col-span-4 aspect-[4/3] md:aspect-auto bg-[#f2e6dc]">
                  <img
                    src={resolveCuisineArtwork(restaurantMenu.restaurant.cuisine)}
                    alt={restaurantMenu.restaurant.name}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="md:col-span-8 p-6 sm:p-8 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-[0.16em] text-[#9c6b21]">
                        {restaurantMenu.restaurant.cuisine} · {restaurantMenu.restaurant.city}
                      </span>
                      <span
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                          restaurantMenu.restaurant.isOpen
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-rose-50 text-rose-800 border border-rose-200'
                        }`}
                      >
                        {restaurantMenu.restaurant.isOpen ? 'Open Now' : 'Currently Closed'} ·{' '}
                        {restaurantMenu.restaurant.openHours}
                      </span>
                    </div>

                    <h2 className="text-2xl sm:text-3xl font-bold text-[#2c1e35]">
                      {restaurantMenu.restaurant.name}
                    </h2>
                    <p className="text-sm text-[#5f4f6b] leading-relaxed">
                      {restaurantMenu.restaurant.description}
                    </p>
                  </div>

                  {restaurantMenu.restaurant.hasSuspiciousContent && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-center gap-2 text-xs text-amber-950">
                      <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0" />
                      <span>
                        Notice: Suspicious text in this restaurant description was quarantined from policy evaluation.
                      </span>
                    </div>
                  )}

                  {restaurantMenu.appliedPolicy.limitations.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                      {restaurantMenu.appliedPolicy.limitations.map((lim) => (
                        <p key={lim}>{lim}</p>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#eadcf0]">
                    <div className="flex items-center gap-4 text-xs text-[#5f4f6b]">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#2c1e35]">
                        <Star className="h-3.5 w-3.5 fill-[#d99b43] text-[#d99b43]" />
                        {restaurantMenu.restaurant.rating.toFixed(1)}
                      </span>
                      <span>
                        Policy: <strong className="uppercase">{restaurantMenu.appliedPolicy.diet}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAskGenieAboutRestaurant(restaurantMenu.restaurant.name)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#d7bee6] bg-[#f7f0fb] px-3.5 py-2 text-xs font-semibold text-[#4d2c6d] hover:bg-white cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Ask Genie About Menu
                    </button>
                  </div>
                </div>
              </div>

              {/* Dishes Grid */}
              <div className="space-y-4">
                <h3 className="text-xl font-bold text-[#2c1e35]">
                  Menu Items ({restaurantMenu.items.length})
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {restaurantMenu.items.map((dish: MenuDishDTO) => {
                    const isAdding = addingDishId === dish.dishId;
                    const canAdd =
                      dish.eligible && dish.available && restaurantMenu.restaurant.isOpen;

                    return (
                      <div
                        key={dish.dishId}
                        className={`rounded-3xl p-5 flex flex-col justify-between space-y-4 transition-all ${
                          dish.eligible
                            ? 'tg-glass'
                            : 'rounded-3xl border border-rose-200/90 bg-rose-50/45 backdrop-blur-md'
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-4">
                            <div>
                              <span className="font-mono text-[11px] font-semibold text-[#8c5a20]">
                                {dish.dishId} · {dish.vegType.toUpperCase()}
                                {dish.jainFriendly ? ' · JAIN' : ''}
                              </span>
                              <h4 className="mt-0.5 text-base font-bold text-[#2c1e35]">
                                {dish.name}
                              </h4>
                            </div>
                            <span className="text-lg font-bold tabular-nums text-[#2c1e35]">
                              ₹{dish.price}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 text-xs text-[#695676]">
                            <span className="inline-flex items-center gap-1">
                              <Star className="h-3.5 w-3.5 fill-[#d99b43] text-[#d99b43]" />
                              {dish.rating.toFixed(1)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3.5 w-3.5 text-[#8c5a20]" />~{dish.prepMinutes}m
                              prep
                            </span>
                            <span>
                              Allergens:{' '}
                              {dish.allergens === null
                                ? 'Not disclosed'
                                : dish.allergens.length === 0
                                  ? 'None listed'
                                  : dish.allergens.join(', ')}
                            </span>
                          </div>

                          {dish.eligible ? (
                            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                              Compliant with your diet & allergen profile
                            </div>
                          ) : (
                            <div className="rounded-xl border border-rose-200 bg-white/80 p-3 space-y-1">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                                <ShieldAlert className="h-3.5 w-3.5" />
                                Safety Blocked
                              </div>
                              {dish.rejectionReasons.map((reason, idx) => (
                                <p key={idx} className="text-xs text-rose-900">
                                  [{reason.stage}] {reason.message}
                                </p>
                              ))}
                            </div>
                          )}

                          {dish.limitations.length > 0 && (
                            <p className="text-[11px] text-amber-900 bg-amber-50/90 border border-amber-200 rounded-lg px-2.5 py-1.5">
                              {dish.limitations[0]}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-between pt-3 border-t border-[#eadcf0]/80">
                          <span className="text-[11px] text-[#7c698a]">
                            Spice level {dish.spiceLevel}/5
                          </span>
                          <button
                            type="button"
                            disabled={!canAdd || isAdding}
                            onClick={() => onAddToCart(dish.dishId)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2c1e35] px-4 py-2 text-xs font-semibold text-white hover:bg-[#432d52] disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <ShoppingBag className="h-3.5 w-3.5" />
                            {isAdding
                              ? 'Adding...'
                              : !restaurantMenu.restaurant.isOpen
                                ? 'Kitchen Closed'
                                : !dish.eligible
                                  ? 'Blocked'
                                  : 'Add to Cart'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-3xl tg-glass p-12 text-center text-sm text-[#695676]">
              Could not load menu for this restaurant.
            </div>
          )}
        </div>
      ) : discoveryLoading ? (
        <div className="rounded-3xl tg-glass p-12 text-center text-sm text-[#695676]">
          Discovering safety-verified restaurants in {filters.city ?? 'your city'}...
        </div>
      ) : restaurants.length === 0 ? (
        <div className="rounded-3xl tg-glass-strong p-8 sm:p-10 space-y-6">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#9c6b21]">
              Why Nothing Matched
            </p>
            <h2 className="text-2xl font-bold text-[#2c1e35]">
              No matching kitchens under current filters
            </h2>
            <p className="text-sm text-[#5f4f6b]">
              {discovery?.whyNothingMatched?.summary ??
                'Try relaxing price, ETA, rating, or search keywords. Hard diet and allergen rules are never relaxed.'}
            </p>
          </div>

          {discovery?.whyNothingMatched && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#e7d8ee] bg-white/80 p-4 text-xs text-[#5f4f6b] flex flex-wrap items-center gap-4">
                <span>
                  Evaluated:{' '}
                  <strong className="text-[#2c1e35]">
                    {discovery.whyNothingMatched.totalDishesEvaluated}
                  </strong>{' '}
                  dishes
                </span>
                {discovery.whyNothingMatched.primaryBottleneckStage && (
                  <span>
                    Primary bottleneck:{' '}
                    <strong className="uppercase text-[#6b3fa0]">
                      {discovery.whyNothingMatched.primaryBottleneckStage}
                    </strong>
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-[#8c5a20]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Hard boundaries ({discovery.whyNothingMatched.hardRestrictionsNeverRelaxed.join(', ')}) remain enforced
                </span>
              </div>

              {discovery.whyNothingMatched.suggestedRelaxations.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#736080]">
                    Suggested Soft Filter Relaxations
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    {discovery.whyNothingMatched.suggestedRelaxations.map((rel, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => applySuggestedRelaxation(rel)}
                        className="rounded-xl border border-[#d7bee6] bg-white px-4 py-2 text-xs font-semibold text-[#4d2c6d] hover:bg-[#f7f0fb] cursor-pointer shadow-sm"
                      >
                        {rel.description} ({rel.resultingMatchCount} matches)
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 tg-perspective">
          {restaurants.map((restaurant) => (
            <div
              key={restaurant.id}
              className="rounded-3xl tg-glass tg-card-3d overflow-hidden flex flex-col justify-between"
            >
              <div>
                <div className="aspect-[4/3] w-full overflow-hidden relative bg-[#f2e6dc]">
                  <img
                    src={resolveCuisineArtwork(restaurant.cuisine)}
                    alt={`${restaurant.name} (${restaurant.cuisine})`}
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute top-3 right-3 rounded-xl bg-white/92 backdrop-blur-md px-2.5 py-1 text-xs font-bold text-[#2c1e35] inline-flex items-center gap-1 shadow-sm">
                    <Star className="h-3.5 w-3.5 fill-[#d99b43] text-[#d99b43]" />
                    <span className="tabular-nums">{restaurant.rating.toFixed(1)}</span>
                  </div>
                </div>

                <div className="p-6 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9c6b21]">
                    <span>
                      {restaurant.cuisine} · {restaurant.city}
                    </span>
                    <span className={restaurant.isOpen ? 'text-emerald-700' : 'text-rose-700'}>
                      {restaurant.isOpen ? 'Open' : 'Closed'}
                    </span>
                  </div>
                  <h2 className="text-xl font-bold text-[#2c1e35]">{restaurant.name}</h2>
                  <p className="text-xs text-[#695676] line-clamp-2 leading-relaxed">
                    {restaurant.description}
                  </p>
                </div>
              </div>

              <div className="px-6 pb-6 pt-3 border-t border-[#eadcf0]/80 space-y-3">
                <div className="flex items-center justify-between text-xs text-[#5f4f6b]">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-[#8c5a20]" />~
                    {restaurant.estimatedEtaMinutes} min ETA
                  </span>
                  <span className="font-semibold text-[#2c1e35]">
                    {restaurant.matchingDishCount} safe dish
                    {restaurant.matchingDishCount === 1 ? '' : 'es'}
                  </span>
                </div>

                {restaurant.hasSuspiciousContent && (
                  <p className="text-[11px] text-amber-800">
                    Quarantined description text excluded from policy rules.
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => onSelectRestaurant(restaurant.id)}
                  className="w-full rounded-xl bg-gradient-to-r from-[#3a2449] via-[#5c3673] to-[#8c4b6e] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 transition-opacity cursor-pointer"
                >
                  Inspect Safety-Filtered Menu
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
