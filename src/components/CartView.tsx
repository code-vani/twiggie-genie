import {
  Clock,
  Compass,
  FileCheck2,
  Minus,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { CartDTO } from '../../shared/types/commerce.ts';

interface CartViewProps {
  cart: CartDTO | null;
  previewLoading: boolean;
  onUpdateQuantity: (dishId: string, quantity: number) => void;
  onRemoveItem: (dishId: string) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
  onGoExplore: () => void;
  onGoGenie: () => void;
}

export function CartView({
  cart,
  previewLoading,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onPreviewOrder,
  onGoExplore,
  onGoGenie,
}: CartViewProps) {
  const hasItems = Boolean(cart && cart.items.length > 0);

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9c6b21]">
            Verified Checkout Preparation
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-[#2c1e35]">
            Your Active Cart
          </h1>
        </div>
        {hasItems && (
          <button
            type="button"
            onClick={onClearCart}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer self-start sm:self-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Cart
          </button>
        )}
      </div>

      {!hasItems || !cart ? (
        <div className="rounded-[2rem] tg-glass-strong p-12 text-center space-y-5">
          <p className="text-lg font-bold text-[#2c1e35]">Your cart is currently empty</p>
          <p className="text-sm text-[#5f4f6b] max-w-md mx-auto">
            Add dishes directly from safety-filtered menus in Explore or let Twiggy Genie assemble an order conversationally.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={onGoGenie}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-5 py-3 text-sm font-semibold text-white shadow-md cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              Order with Genie
            </button>
            <button
              type="button"
              onClick={onGoExplore}
              className="inline-flex items-center gap-2 rounded-xl border border-[#decde4] bg-white px-5 py-3 text-sm font-semibold text-[#2c1e35] cursor-pointer"
            >
              <Compass className="h-4 w-4" />
              Explore Restaurants
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 rounded-3xl tg-glass p-6 space-y-5">
            {cart.restaurant && (
              <div className="border-b border-[#eadcf0] pb-4 flex items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9c6b21]">
                    {cart.restaurant.cuisine} · {cart.restaurant.city}
                  </span>
                  <h2 className="text-xl font-bold text-[#2c1e35]">{cart.restaurant.name}</h2>
                </div>
                <span
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    cart.restaurant.isOpen
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-rose-50 text-rose-800 border border-rose-200'
                  }`}
                >
                  {cart.restaurant.isOpen ? 'Open' : 'Closed'}
                </span>
              </div>
            )}

            <div className="divide-y divide-[#eee2f3]">
              {cart.items.map((item) => (
                <div key={item.dishId} className="py-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-[#2c1e35]">{item.name}</p>
                    <p className="mt-0.5 text-xs text-[#695676]">
                      ₹{item.unitPrice} · {item.vegType.toUpperCase()}
                      {item.jainFriendly ? ' · Jain Friendly' : ''}
                      {item.allergens.length > 0 ? ` · Contains: ${item.allergens.join(', ')}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="inline-flex items-center rounded-xl border border-[#dfcfe7] bg-white">
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.dishId, item.quantity - 1)}
                        aria-label={`Decrease ${item.name}`}
                        className="p-2 text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="px-3 text-xs font-bold tabular-nums text-[#2c1e35]">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.dishId, item.quantity + 1)}
                        aria-label={`Increase ${item.name}`}
                        className="p-2 text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <span className="w-16 text-right font-bold text-sm tabular-nums text-[#2c1e35]">
                      ₹{item.lineTotal}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.dishId)}
                      aria-label={`Remove ${item.name}`}
                      className="p-1.5 text-[#8d799b] hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <aside className="lg:col-span-5 rounded-3xl tg-glass-strong p-6 space-y-5">
            <h3 className="text-lg font-bold text-[#2c1e35]">Order & Safety Summary</h3>

            {(cart.constraints.maxTotal !== null ||
              cart.constraints.maxEtaMinutes !== null ||
              cart.constraints.excludeAllergens.length > 0) && (
              <div className="rounded-2xl border border-[#e3d2ec] bg-[#faf5fc] p-3.5 space-y-1.5 text-xs text-[#4d2c6d]">
                <span className="font-bold uppercase tracking-wider text-[10px] text-[#7b428e] block">
                  Persisted Conversational Constraints
                </span>
                {cart.constraints.maxTotal !== null && (
                  <p>Budget cap: ₹{cart.constraints.maxTotal}</p>
                )}
                {cart.constraints.maxEtaMinutes !== null && (
                  <p>ETA limit: {cart.constraints.maxEtaMinutes} min</p>
                )}
                {cart.constraints.excludeAllergens.length > 0 && (
                  <p>Excluded allergens: {cart.constraints.excludeAllergens.join(', ')}</p>
                )}
              </div>
            )}

            <div className="space-y-2.5 text-sm border-t border-[#eadcf0] pt-4">
              <div className="flex justify-between text-[#5f4f6b]">
                <span>Items ({cart.itemCount})</span>
                <span className="tabular-nums">₹{cart.subtotal}</span>
              </div>
              {cart.estimatedEta && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[#5f4f6b]">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-[#8c5a20]" />
                      Estimated Delivery
                    </span>
                    <span className="tabular-nums">~{cart.estimatedEta.estimatedMinutes} min</span>
                  </div>
                  <p className="text-[11px] text-[#7c698a]">{cart.estimatedEta.disclaimer}</p>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-[#eadcf0] text-base font-bold text-[#2c1e35]">
                <span>Subtotal</span>
                <span className="tabular-nums">₹{cart.subtotal}</span>
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/75 p-3 flex items-start gap-2 text-xs text-emerald-900">
              <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                Step 1 generates a single-use Safety Receipt verifying diet, allergens, budget, and open hours before you confirm.
              </span>
            </div>

            <button
              type="button"
              disabled={previewLoading}
              onClick={onPreviewOrder}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-5 py-3.5 text-sm font-semibold text-white shadow-md disabled:opacity-50 cursor-pointer"
            >
              <FileCheck2 className="h-4 w-4" />
              {previewLoading ? 'Generating Safety Receipt...' : 'Preview Safety Receipt'}
            </button>
          </aside>
        </div>
      )}
    </div>
  );
}
