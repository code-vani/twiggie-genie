import { Clock, FileCheck2, Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react';
import type { CartDTO } from '../../shared/types/commerce.ts';

interface CartDrawerProps {
  open: boolean;
  cart: CartDTO | null;
  onClose: () => void;
  onUpdateQuantity: (dishId: string, quantity: number) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
  onOpenFullCartPage: () => void;
}

export function CartDrawer({
  open,
  cart,
  onClose,
  onUpdateQuantity,
  onClearCart,
  onPreviewOrder,
  onOpenFullCartPage,
}: CartDrawerProps) {
  if (!open) return null;

  const hasItems = Boolean(cart && cart.items.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#21132b]/45 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Shopping cart drawer"
    >
      <div className="w-full max-w-md tg-glass-strong h-full shadow-2xl flex flex-col justify-between p-6">
        <div className="space-y-5 overflow-y-auto pr-1">
          <div className="flex items-center justify-between border-b border-[#eadcf0] pb-4">
            <div className="flex items-center gap-2.5">
              <ShoppingBag className="h-5 w-5 text-[#6b3fa0]" />
              <h2 className="text-lg font-bold text-[#2c1e35]">Active Cart</h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close cart drawer"
              className="rounded-lg p-1.5 text-[#736080] hover:bg-white hover:text-[#2c1e35] cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {!hasItems || !cart ? (
            <div className="py-16 text-center space-y-3 text-[#695676]">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#f3eaf8] text-[#6b3fa0]">
                <ShoppingBag className="h-6 w-6" />
              </div>
              <p className="text-sm font-medium text-[#2c1e35]">Your cart is empty</p>
              <p className="text-xs">
                Ask Twiggy Genie or browse Explore to add diet-compliant dishes.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {cart.restaurant && (
                <div className="rounded-2xl border border-[#e6d5ee] bg-white/80 p-3.5 text-xs">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#9c6b21]">
                    Single-Restaurant Cart
                  </span>
                  <span className="mt-0.5 block font-bold text-sm text-[#2c1e35]">
                    {cart.restaurant.name}
                  </span>
                  <span className="text-[#695676]">
                    {cart.restaurant.cuisine} · {cart.restaurant.city}
                  </span>
                </div>
              )}

              {(cart.constraints.maxTotal !== null ||
                cart.constraints.maxEtaMinutes !== null ||
                cart.constraints.excludeAllergens.length > 0) && (
                <div className="rounded-2xl border border-[#ead9f2] bg-[#faf5fc] p-3 text-[11px] text-[#4d2c6d] space-y-1">
                  <span className="font-semibold uppercase tracking-wider block text-[10px] text-[#7b428e]">
                    Active Cart Constraints
                  </span>
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {cart.constraints.maxTotal !== null && (
                      <span>Max Total: ₹{cart.constraints.maxTotal}</span>
                    )}
                    {cart.constraints.maxEtaMinutes !== null && (
                      <span>Max ETA: {cart.constraints.maxEtaMinutes} min</span>
                    )}
                    {cart.constraints.excludeAllergens.length > 0 && (
                      <span>Exclude: {cart.constraints.excludeAllergens.join(', ')}</span>
                    )}
                  </div>
                </div>
              )}

              <div className="divide-y divide-[#eee2f3]">
                {cart.items.map((item) => (
                  <div key={item.dishId} className="py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-[#2c1e35] truncate">{item.name}</p>
                      <p className="text-xs text-[#695676] tabular-nums">
                        ₹{item.unitPrice} · {item.vegType.toUpperCase()}
                        {item.jainFriendly ? ' · Jain' : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="inline-flex items-center rounded-xl border border-[#dfcfe7] bg-white">
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity(item.dishId, item.quantity - 1)}
                          aria-label={`Decrease ${item.name}`}
                          className="p-1.5 text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="px-2.5 text-xs font-bold tabular-nums text-[#2c1e35]">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity(item.dishId, item.quantity + 1)}
                          aria-label={`Increase ${item.name}`}
                          className="p-1.5 text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <span className="w-14 text-right font-bold text-sm tabular-nums text-[#2c1e35]">
                        ₹{item.lineTotal}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t border-[#eadcf0] pt-4 space-y-2 text-sm">
                <div className="flex justify-between font-bold text-[#2c1e35]">
                  <span>Subtotal</span>
                  <span className="tabular-nums">₹{cart.subtotal}</span>
                </div>
                {cart.estimatedEta && (
                  <div className="flex items-center justify-between text-xs text-[#695676]">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-[#8c5a20]" />
                      Estimated Delivery
                    </span>
                    <span className="tabular-nums">~{cart.estimatedEta.estimatedMinutes} min</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {hasItems && (
          <div className="border-t border-[#eadcf0] pt-4 space-y-2.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                onPreviewOrder();
              }}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-5 py-3 text-sm font-semibold text-white shadow-md cursor-pointer"
            >
              <FileCheck2 className="h-4 w-4" />
              Generate Safety Receipt
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenFullCartPage}
                className="flex-1 rounded-xl border border-[#dfcfe7] bg-white px-3 py-2 text-xs font-semibold text-[#2c1e35] hover:bg-[#faf5fc] cursor-pointer"
              >
                Full Cart View
              </button>
              <button
                type="button"
                onClick={onClearCart}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
