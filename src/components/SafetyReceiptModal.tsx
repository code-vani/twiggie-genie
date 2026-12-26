import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { OrderPreviewResponse } from '../../shared/types/commerce.ts';

interface SafetyReceiptModalProps {
  open: boolean;
  preview: OrderPreviewResponse | null;
  placingOrder: boolean;
  onClose: () => void;
  onConfirmOrder: (confirmationId: string, acknowledge: boolean) => void;
}

export function SafetyReceiptModal({
  open,
  preview,
  placingOrder,
  onClose,
  onConfirmOrder,
}: SafetyReceiptModalProps) {
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    setAcknowledged(false);
  }, [preview?.confirmation_id, open]);

  if (!open || !preview) return null;

  const receipt = preview.safety_receipt;
  const requiresAck =
    preview.requires_acknowledgement || receipt.pricing.requiresAcknowledgement;
  const ackReasons =
    preview.acknowledgement_reasons.length > 0
      ? preview.acknowledgement_reasons
      : receipt.pricing.acknowledgementReasons;

  const canConfirm = !placingOrder && (!requiresAck || acknowledged);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#21132b]/55 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Safety Receipt Confirmation"
    >
      <div className="w-full max-w-2xl rounded-[2rem] tg-glass-strong overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="border-b border-[#eadcf0] bg-gradient-to-r from-[#f7eefb] via-[#fdf2f6] to-[#fcf5e8] px-6 py-4 flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#9c6b21]">
              Verified Safety Receipt
            </p>
            <h2 className="text-xl font-bold text-[#2c1e35]">{preview.restaurant.name}</h2>
            <p className="text-xs text-[#695676]">
              {preview.restaurant.cuisine} · {preview.restaurant.city} · Open:{' '}
              {preview.restaurant.openHours}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Safety Receipt"
            className="rounded-lg p-1.5 text-[#736080] hover:bg-white hover:text-[#2c1e35] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {/* Diet & Confirmation ID */}
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/85 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                Diet & Policy Verified ({receipt.dietChecked.userDiet.toUpperCase()})
              </span>
              <span className="text-[11px] font-semibold text-emerald-800">
                Expires {new Date(preview.expires_at).toLocaleTimeString()}
              </span>
            </div>
            <p className="font-mono text-[11px] text-emerald-950 bg-white/80 border border-emerald-200 rounded-lg px-2.5 py-1.5 break-all">
              Confirmation ID: {preview.confirmation_id}
            </p>
          </div>

          {/* Allergen Audit */}
          <div className="rounded-2xl border border-[#e7d8ee] bg-white/80 p-4 space-y-2 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-[#2c1e35]">
              <ShieldCheck className="h-4 w-4 text-[#6b3fa0]" />
              <span>Allergen Verification</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[#5f4f6b]">
              <div>
                <span className="font-semibold text-[#2c1e35]">Profile Excluded: </span>
                {receipt.allergensExcluded.canonicalExcluded.length > 0
                  ? receipt.allergensExcluded.canonicalExcluded.join(', ')
                  : 'None declared'}
              </div>
              <div>
                <span className="font-semibold text-[#2c1e35]">Session Excluded: </span>
                {receipt.allergensExcluded.conversationalExcluded.length > 0
                  ? receipt.allergensExcluded.conversationalExcluded.join(', ')
                  : 'None'}
              </div>
            </div>
          </div>

          {/* Missing Allergen / Fish Warnings */}
          {(receipt.missingAllergenWarnings.length > 0 || receipt.fishLimitation.applicable) && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-4 space-y-1.5 text-xs text-amber-950">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                <span>Important Allergen Disclosures</span>
              </div>
              {receipt.missingAllergenWarnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
              {receipt.fishLimitation.applicable && receipt.fishLimitation.warning && (
                <p>{receipt.fishLimitation.warning}</p>
              )}
            </div>
          )}

          {/* Items Breakdown */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-[#2c1e35]">Itemized Safety Breakdown</h3>
            <div className="divide-y divide-[#eee2f3] rounded-2xl border border-[#e7d8ee] bg-white/80 px-4 py-2">
              {preview.items.map((item) => (
                <div key={item.dishId} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                  <div>
                    <span className="font-semibold text-[#2c1e35]">{item.name}</span>
                    <span className="ml-2 text-xs text-[#695676]">× {item.quantity}</span>
                    <span className="block text-[11px] text-[#7c698a]">
                      {item.vegType.toUpperCase()}
                      {item.jainFriendly ? ' · Jain Friendly' : ''}
                      {item.allergens.length > 0
                        ? ` · Allergens: ${item.allergens.join(', ')}`
                        : ''}
                    </span>
                  </div>
                  <span className="font-bold tabular-nums text-[#2c1e35]">₹{item.lineTotal}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Delivery, Pricing, and ETA */}
          <div className="rounded-2xl border border-[#e7d8ee] bg-white/80 p-4 space-y-2 text-xs text-[#5f4f6b]">
            <div className="flex items-start gap-2">
              <MapPin className="h-4 w-4 text-[#8c5a20] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#2c1e35]">Delivery Address: </strong>
                {preview.delivery_address || 'City default delivery zone'}
              </span>
            </div>
            <div className="flex items-start gap-2">
              <Clock className="h-4 w-4 text-[#8c5a20] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#2c1e35]">
                  ~{preview.estimated_eta.estimatedMinutes} min
                </strong>{' '}
                ({preview.estimated_eta.distanceKm.toFixed(1)} km) · {preview.estimated_eta.disclaimer}
              </span>
            </div>
            <div className="pt-2 border-t border-[#eee2f3] flex items-center justify-between text-base font-bold text-[#2c1e35]">
              <span>Total Payable</span>
              <span className="tabular-nums">₹{preview.total}</span>
            </div>
            {receipt.pricing.profileBudget !== null && (
              <p className="text-[11px] text-[#7c698a]">
                Saved profile budget: ₹{receipt.pricing.profileBudget}
                {receipt.pricing.conversationalMaxTotal !== null
                  ? ` · Session budget cap: ₹${receipt.pricing.conversationalMaxTotal}`
                  : ''}
              </p>
            )}
          </div>

          {/* Explicit Acknowledgement Checkbox when required */}
          {requiresAck && (
            <div className="rounded-2xl border border-[#df9f53] bg-[#fdf4e4] p-4 space-y-3">
              <div className="flex items-start gap-2 text-xs font-semibold text-[#754510]">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p>Additional Confirmation Required</p>
                  {ackReasons.map((reason) => (
                    <p key={reason} className="font-normal">
                      • {reason}
                    </p>
                  ))}
                </div>
              </div>
              <label className="flex items-start gap-2.5 text-xs font-medium text-[#2c1e35] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  className="mt-0.5 accent-[#6b3fa0]"
                />
                <span>
                  I explicitly acknowledge these budget/high-value notices and authorize placing this order.
                </span>
              </label>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="border-t border-[#eadcf0] bg-white/80 px-6 py-4 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#dfcfe7] bg-white px-4 py-2.5 text-xs font-semibold text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer"
          >
            Back to Cart
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => onConfirmOrder(preview.confirmation_id, requiresAck ? acknowledged : false)}
            className="rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-6 py-2.5 text-sm font-semibold text-white shadow-md disabled:opacity-45 transition-opacity cursor-pointer"
          >
            {placingOrder ? 'Placing Order...' : 'Confirm & Place Order'}
          </button>
        </div>
      </div>
    </div>
  );
}
