import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FastForward,
  Loader2,
  MapPin,
  Package,
  RotateCcw,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import type { OrderDTO, OrderLifecycleStatus } from '../../shared/types/commerce.ts';
import type { GroupOrderTrackingDTO } from '../../shared/types/groupOrder.ts';

interface OrdersViewProps {
  orders: OrderDTO[];
  selectedOrderId: string | null;
  selectedOrder: OrderDTO | null;
  selectedOrderLoading?: boolean;
  selectedOrderError?: string | null;
  selectedGroupTracking?: GroupOrderTrackingDTO | null;
  selectedGroupTrackingLoading?: boolean;
  selectedGroupTrackingError?: string | null;
  mutatingOrderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onClearGroupTracking?: () => void;
  onRetryOrderLoad?: () => void;
  onAdvanceOrder: (orderId: string) => void;
  onCancelOrder: (orderId: string) => void;
}

const LIFECYCLE_STEPS: readonly OrderLifecycleStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const CANCELLABLE = new Set<OrderLifecycleStatus>(['PLACED', 'ACCEPTED']);
const ADVANCEABLE = new Set<OrderLifecycleStatus>([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
]);

function statusPillTone(status: OrderLifecycleStatus): string {
  switch (status) {
    case 'DELIVERED':
      return 'bg-emerald-50 border-emerald-200 text-emerald-900';
    case 'CANCELLED':
      return 'bg-rose-50 border-rose-200 text-rose-900';
    default:
      return 'bg-[#f6e8fc] border-[#d9b8ec] text-[#4b236c]';
  }
}

export function OrdersView({
  orders,
  selectedOrderId,
  selectedOrder,
  selectedOrderLoading = false,
  selectedOrderError = null,
  selectedGroupTracking = null,
  selectedGroupTrackingLoading = false,
  selectedGroupTrackingError = null,
  mutatingOrderId,
  onSelectOrder,
  onClearGroupTracking,
  onRetryOrderLoad,
  onAdvanceOrder,
  onCancelOrder,
}: OrdersViewProps) {
  const viewingGroupTracking = Boolean(
    selectedGroupTracking || selectedGroupTrackingLoading || selectedGroupTrackingError
  );

  function handleBackToAll() {
    onClearGroupTracking?.();
    onSelectOrder(null);
  }

  return (
    <div className="space-y-8">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#9b3d7a]">
          Fulfillment &amp; Audit History
        </p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-[#2b173c]">
          Order History &amp; Live Tracking
        </h1>
        <p className="mt-1 text-sm text-[#5d466d]">
          Inspect Safety Receipts, follow status progression, simulate kitchen handoffs, or cancel early-stage orders.
        </p>
      </div>

      {viewingGroupTracking ? (
        <div className="space-y-6">
          <button
            type="button"
            onClick={handleBackToAll}
            className="inline-flex items-center gap-2 rounded-xl border border-[#dfcae9] bg-white/85 px-4 py-2 text-xs font-semibold text-[#2b173c] hover:bg-white cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to All Orders
          </button>

          {selectedGroupTrackingLoading ? (
            <div className="rounded-3xl tg-glass p-12 flex items-center justify-center gap-2.5 text-sm text-[#5d466d]">
              <Loader2 className="h-5 w-5 animate-spin text-[#7c3aed]" />
              Loading group order tracking…
            </div>
          ) : selectedGroupTrackingError ? (
            <div
              role="alert"
              className="rounded-3xl border border-rose-200 bg-rose-50/95 p-8 text-center space-y-4"
            >
              <AlertCircle className="h-8 w-8 mx-auto text-rose-600" />
              <div className="space-y-1">
                <p className="text-base font-bold text-rose-950">Unable to load group order</p>
                <p className="text-sm text-rose-800 max-w-md mx-auto">
                  {selectedGroupTrackingError}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {onRetryOrderLoad && (
                  <button
                    type="button"
                    onClick={onRetryOrderLoad}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-900 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Try Again
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleBackToAll}
                  className="rounded-xl border border-rose-200 bg-white px-4 py-2 text-xs font-semibold text-rose-900 hover:bg-rose-100 cursor-pointer"
                >
                  Back to All Orders
                </button>
              </div>
            </div>
          ) : selectedGroupTracking ? (
            <div className="rounded-[2rem] tg-glass-strong p-6 sm:p-8 space-y-7">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#ead8f1] pb-6">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7b2f8c]">
                    <Users className="h-3.5 w-3.5" />
                    Group Order · {selectedGroupTracking.groupTitle} ·{' '}
                    {selectedGroupTracking.participantCount} participants · Order #
                    {selectedGroupTracking.orderId.slice(0, 8)}
                  </span>
                  <h2 className="mt-1 text-2xl font-bold text-[#2b173c]">
                    {selectedGroupTracking.restaurantName}
                  </h2>
                  <p className="mt-1 text-xs text-[#654c77]">
                    Placed {new Date(selectedGroupTracking.placedAt).toLocaleString()} ·{' '}
                    {selectedGroupTracking.city} · Viewing as{' '}
                    {selectedGroupTracking.isOwner ? 'Group Owner' : 'Participant (read-only)'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-xl border px-3 py-1.5 text-xs font-bold uppercase ${statusPillTone(
                      selectedGroupTracking.status
                    )}`}
                  >
                    {selectedGroupTracking.status.replace(/_/g, ' ')}
                  </span>

                  {selectedGroupTracking.isOwner &&
                    ADVANCEABLE.has(selectedGroupTracking.status) && (
                      <button
                        type="button"
                        disabled={mutatingOrderId === selectedGroupTracking.orderId}
                        onClick={() => onAdvanceOrder(selectedGroupTracking.orderId)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#2b173c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#42235b] disabled:opacity-50 cursor-pointer"
                      >
                        <FastForward className="h-3.5 w-3.5" />
                        Advance Status
                      </button>
                    )}

                  {selectedGroupTracking.isOwner &&
                    CANCELLABLE.has(selectedGroupTracking.status) && (
                      <button
                        type="button"
                        disabled={mutatingOrderId === selectedGroupTracking.orderId}
                        onClick={() => onCancelOrder(selectedGroupTracking.orderId)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancel Order
                      </button>
                    )}
                </div>
              </div>

              {selectedGroupTracking.status === 'CANCELLED' ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50/90 p-4 flex items-center gap-3 text-sm text-rose-900">
                  <XCircle className="h-5 w-5 text-rose-700 shrink-0" />
                  <span>
                    This group order was cancelled
                    {selectedGroupTracking.cancelledAt
                      ? ` at ${new Date(selectedGroupTracking.cancelledAt).toLocaleString()}`
                      : ''}
                    .
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {LIFECYCLE_STEPS.map((step, idx) => {
                    const activeIdx = LIFECYCLE_STEPS.indexOf(selectedGroupTracking.status);
                    const reached = activeIdx >= idx;
                    const current = selectedGroupTracking.status === step;
                    return (
                      <div
                        key={step}
                        className={`rounded-2xl border p-3 text-xs transition-colors ${
                          current
                            ? 'border-[#8b3fd0] bg-white shadow-sm font-bold text-[#2b173c]'
                            : reached
                              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900 font-medium'
                              : 'border-[#ead8f1] bg-white/50 text-[#866d98]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-mono text-[10px]">0{idx + 1}</span>
                          {reached && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                        </div>
                        <span className="block">{step.replace(/_/g, ' ')}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 space-y-3">
                  <h3 className="text-sm font-bold text-[#2b173c]">Group Order Dishes</h3>
                  <div className="divide-y divide-[#eee0f4] rounded-2xl border border-[#e6d3ef] bg-white/85 px-4 py-2">
                    {selectedGroupTracking.items.map((item, idx) => (
                      <div
                        key={`${item.dishId}-${idx}`}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div>
                          <p className="font-semibold text-sm text-[#2b173c]">{item.name}</p>
                          <p className="text-xs text-[#654c77]">
                            Qty {item.quantity} × ₹{item.unitPrice} · {item.vegType.toUpperCase()}
                            {item.jainFriendly ? ' · Jain' : ''}
                          </p>
                        </div>
                        <span className="font-bold tabular-nums text-sm text-[#2b173c]">
                          ₹{item.lineTotal}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 rounded-2xl border border-[#e6d3ef] bg-white/85 p-4 space-y-3 text-xs text-[#5d466d]">
                  <div className="flex items-center gap-1.5 font-bold text-sm text-[#2b173c]">
                    <ShieldCheck className="h-4 w-4 text-[#7c3aed]" />
                    <span>Group Safety Summary</span>
                  </div>
                  <p>
                    <strong className="text-[#2b173c]">Strictest Diet Checked:</strong>{' '}
                    {selectedGroupTracking.dietChecked.toUpperCase()}
                  </p>
                  <p>
                    <strong className="text-[#2b173c]">Allergens Excluded:</strong>{' '}
                    {selectedGroupTracking.allergensExcluded.length > 0
                      ? selectedGroupTracking.allergensExcluded.join(', ')
                      : 'None'}
                  </p>
                  <p className="flex items-start gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-[#9b3d7a] shrink-0 mt-0.5" />
                    <span>
                      ~{selectedGroupTracking.estimatedEtaMinutes} min ETA ·{' '}
                      {selectedGroupTracking.etaDisclaimer}
                    </span>
                  </p>
                  <div className="pt-2 border-t border-[#eee0f4] flex justify-between text-sm font-bold text-[#2b173c]">
                    <span>Group Total</span>
                    <span className="tabular-nums">₹{selectedGroupTracking.total}</span>
                  </div>
                </div>
              </div>

              <div className="border-t border-[#ead8f1] pt-5 space-y-3">
                <h3 className="text-sm font-bold text-[#2b173c]">Status History Timeline</h3>
                <div className="space-y-3">
                  {selectedGroupTracking.statusHistory.map((entry) => (
                    <div key={entry.id} className="flex items-start gap-3 text-xs">
                      <span className="mt-1.5 h-2 w-2 rounded-full bg-[#7c3aed] shrink-0" />
                      <div>
                        <span className="font-bold uppercase text-[#2b173c]">
                          {entry.status.replace(/_/g, ' ')}
                        </span>
                        <span className="ml-2 text-[#866d98]">
                          {new Date(entry.changedAt).toLocaleTimeString()} · {entry.actor}
                        </span>
                        <p className="mt-0.5 text-[#5d466d]">{entry.note}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : selectedOrderId ? (
        <div className="space-y-6">
          <button
            type="button"
            onClick={handleBackToAll}
            className="inline-flex items-center gap-2 rounded-xl border border-[#dfcae9] bg-white/85 px-4 py-2 text-xs font-semibold text-[#2b173c] hover:bg-white cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to All Orders
          </button>

          {selectedOrderLoading ? (
            <div className="rounded-3xl tg-glass p-12 flex items-center justify-center gap-2.5 text-sm text-[#5d466d]">
              <Loader2 className="h-5 w-5 animate-spin text-[#7c3aed]" />
              Loading order details...
            </div>
          ) : selectedOrderError ? (
            <div
              role="alert"
              className="rounded-3xl border border-rose-200 bg-rose-50/95 p-8 text-center space-y-4"
            >
              <AlertCircle className="h-8 w-8 mx-auto text-rose-600" />
              <div className="space-y-1">
                <p className="text-base font-bold text-rose-950">Could not load order details</p>
                <p className="text-sm text-rose-800 max-w-md mx-auto">{selectedOrderError}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {onRetryOrderLoad && (
                  <button
                    type="button"
                    onClick={onRetryOrderLoad}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-900 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Try Again
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleBackToAll}
                  className="rounded-xl border border-rose-200 bg-white px-4 py-2 text-xs font-semibold text-rose-900 hover:bg-rose-100 cursor-pointer"
                >
                  Back to All Orders
                </button>
              </div>
            </div>
          ) : selectedOrder ? (
            <div className="rounded-[2rem] tg-glass-strong p-6 sm:p-8 space-y-7">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#ead8f1] pb-6">
                <div>
                  <span className="font-mono text-xs font-semibold text-[#9b3d7a]">
                    Order #{selectedOrder.orderId.slice(0, 8)} · Confirmation{' '}
                    {selectedOrder.confirmationId.slice(0, 12)}…
                  </span>
                  <h2 className="mt-1 text-2xl font-bold text-[#2b173c]">
                    {selectedOrder.restaurantName}
                  </h2>
                  <p className="mt-1 text-xs text-[#654c77]">
                    Placed {new Date(selectedOrder.placedAt).toLocaleString()} · {selectedOrder.city}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-xl border px-3 py-1.5 text-xs font-bold uppercase ${statusPillTone(
                      selectedOrder.status
                    )}`}
                  >
                    {selectedOrder.status.replace(/_/g, ' ')}
                  </span>

                  {ADVANCEABLE.has(selectedOrder.status) && (
                    <button
                      type="button"
                      disabled={mutatingOrderId === selectedOrder.orderId}
                      onClick={() => onAdvanceOrder(selectedOrder.orderId)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#2b173c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#42235b] disabled:opacity-50 cursor-pointer"
                    >
                      <FastForward className="h-3.5 w-3.5" />
                      Advance Status
                    </button>
                  )}

                  {CANCELLABLE.has(selectedOrder.status) && (
                    <button
                      type="button"
                      disabled={mutatingOrderId === selectedOrder.orderId}
                      onClick={() => onCancelOrder(selectedOrder.orderId)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Cancel Order
                    </button>
                  )}
                </div>
              </div>

              {selectedOrder.status === 'CANCELLED' ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50/90 p-4 flex items-center gap-3 text-sm text-rose-900">
                  <XCircle className="h-5 w-5 text-rose-700 shrink-0" />
                  <span>
                    This order was cancelled
                    {selectedOrder.cancelledAt
                      ? ` at ${new Date(selectedOrder.cancelledAt).toLocaleString()}`
                      : ''}
                    .
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {LIFECYCLE_STEPS.map((step, idx) => {
                    const activeIdx = LIFECYCLE_STEPS.indexOf(selectedOrder.status);
                    const reached = activeIdx >= idx;
                    const current = selectedOrder.status === step;
                    return (
                      <div
                        key={step}
                        className={`rounded-2xl border p-3 text-xs transition-colors ${
                          current
                            ? 'border-[#8b3fd0] bg-white shadow-sm font-bold text-[#2b173c]'
                            : reached
                              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900 font-medium'
                              : 'border-[#ead8f1] bg-white/50 text-[#866d98]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-mono text-[10px]">0{idx + 1}</span>
                          {reached && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                        </div>
                        <span className="block">{step.replace(/_/g, ' ')}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 space-y-3">
                  <h3 className="text-sm font-bold text-[#2b173c]">Ordered Dishes</h3>
                  <div className="divide-y divide-[#eee0f4] rounded-2xl border border-[#e6d3ef] bg-white/85 px-4 py-2">
                    {selectedOrder.items.map((item, idx) => (
                      <div
                        key={`${item.dishId}-${idx}`}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div>
                          <p className="font-semibold text-sm text-[#2b173c]">{item.name}</p>
                          <p className="text-xs text-[#654c77]">
                            Qty {item.quantity} × ₹{item.unitPrice} · {item.vegType.toUpperCase()}
                            {item.jainFriendly ? ' · Jain' : ''}
                          </p>
                        </div>
                        <span className="font-bold tabular-nums text-sm text-[#2b173c]">
                          ₹{item.lineTotal}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 rounded-2xl border border-[#e6d3ef] bg-white/85 p-4 space-y-3 text-xs text-[#5d466d]">
                  <div className="flex items-center gap-1.5 font-bold text-sm text-[#2b173c]">
                    <ShieldCheck className="h-4 w-4 text-[#7c3aed]" />
                    <span>Archived Safety Receipt</span>
                  </div>
                  <p>
                    <strong className="text-[#2b173c]">Diet Checked:</strong>{' '}
                    {selectedOrder.safetyReceipt.dietChecked.userDiet.toUpperCase()}
                  </p>
                  <p>
                    <strong className="text-[#2b173c]">Allergens Excluded:</strong>{' '}
                    {selectedOrder.safetyReceipt.allergensExcluded.canonicalExcluded.length > 0
                      ? selectedOrder.safetyReceipt.allergensExcluded.canonicalExcluded.join(', ')
                      : 'None'}
                  </p>
                  <p className="flex items-start gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-[#9b3d7a] shrink-0 mt-0.5" />
                    <span>{selectedOrder.deliveryAddress || selectedOrder.city}</span>
                  </p>
                  <p className="flex items-start gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-[#9b3d7a] shrink-0 mt-0.5" />
                    <span>
                      ~{selectedOrder.estimatedEtaMinutes} min ETA ·{' '}
                      {selectedOrder.safetyReceipt.eta.disclaimer}
                    </span>
                  </p>
                  <div className="pt-2 border-t border-[#eee0f4] flex justify-between text-sm font-bold text-[#2b173c]">
                    <span>Total Paid</span>
                    <span className="tabular-nums">₹{selectedOrder.total}</span>
                  </div>
                </div>
              </div>

              <div className="border-t border-[#ead8f1] pt-5 space-y-3">
                <h3 className="text-sm font-bold text-[#2b173c]">Status History Timeline</h3>
                <div className="space-y-3">
                  {selectedOrder.statusHistory.map((entry) => (
                    <div key={entry.id} className="flex items-start gap-3 text-xs">
                      <span className="mt-1.5 h-2 w-2 rounded-full bg-[#7c3aed] shrink-0" />
                      <div>
                        <span className="font-bold uppercase text-[#2b173c]">
                          {entry.status.replace(/_/g, ' ')}
                        </span>
                        <span className="ml-2 text-[#866d98]">
                          {new Date(entry.changedAt).toLocaleTimeString()} · {entry.actor}
                        </span>
                        <p className="mt-0.5 text-[#5d466d]">{entry.note}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-3xl tg-glass p-12 text-center text-sm text-[#654c77]">
              Order not found. Select another order from your history.
            </div>
          )}
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-3xl tg-glass p-12 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f3e6fa] text-[#7c3aed]">
            <Package className="h-6 w-6" />
          </div>
          <p className="text-base font-bold text-[#2b173c]">No orders placed yet</p>
          <p className="text-xs text-[#654c77]">
            Once you confirm a Safety Receipt, your live order tracking timeline will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => (
            <button
              key={order.orderId}
              type="button"
              onClick={() => onSelectOrder(order.orderId)}
              className="w-full text-left rounded-3xl tg-glass p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-[#b984dc] transition-all cursor-pointer"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-lg font-bold text-[#2b173c]">{order.restaurantName}</span>
                  <span
                    className={`rounded-lg border px-2.5 py-0.5 text-[11px] font-bold uppercase ${statusPillTone(
                      order.status
                    )}`}
                  >
                    {order.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <p className="text-xs text-[#654c77]">
                  {order.items.length} item{order.items.length === 1 ? '' : 's'} ·{' '}
                  <strong className="text-[#2b173c] tabular-nums">₹{order.total}</strong> · ETA ~
                  {order.estimatedEtaMinutes} min · Placed{' '}
                  {new Date(order.placedAt).toLocaleString()}
                </p>
              </div>
              <span className="text-xs font-semibold text-[#7c3aed] shrink-0">
                Inspect Timeline &amp; Receipt →
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
