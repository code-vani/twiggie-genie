import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { ToolTraceEntry } from '../../shared/types/chat.ts';

export interface LiveToolCallItem {
  callId: string;
  toolName: string;
  status: 'running' | 'completed';
  inputSummary?: Record<string, unknown>;
  trace?: ToolTraceEntry;
}

interface McpTracePanelProps {
  traces: ToolTraceEntry[];
  liveCalls?: LiveToolCallItem[];
  defaultExpanded?: boolean;
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Discovery & Policy Filter',
  get_menu: 'Menu Safety Inspection',
  get_cart: 'Cart Inspection',
  add_to_cart: 'Validated Add to Cart',
  update_cart_item: 'Validated Cart Update',
  remove_cart_item: 'Remove Cart Item',
  preview_order: 'Safety Receipt Preview',
  place_order: 'Confirmed Order Placement',
  get_order: 'Order Status Tracking',
};

function formatCompactJson(obj: Record<string, unknown> | undefined): string {
  if (!obj || Object.keys(obj).length === 0) return '';
  try {
    return JSON.stringify(obj, null, 2);
  } catch {
    return '';
  }
}

export function McpTracePanel({
  traces,
  liveCalls = [],
  defaultExpanded = false,
}: McpTracePanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [openJsonIds, setOpenJsonIds] = useState<Record<string, boolean>>({});

  const items: LiveToolCallItem[] =
    liveCalls.length > 0
      ? liveCalls
      : traces.map((trace) => ({
          callId: trace.callId,
          toolName: trace.toolName,
          status: 'completed' as const,
          inputSummary: trace.inputSummary,
          trace,
        }));

  if (items.length === 0) return null;

  const failedCount = items.filter((i) => i.trace && !i.trace.ok).length;
  const runningCount = items.filter((i) => i.status === 'running').length;
  const totalMs = items.reduce((acc, i) => acc + (i.trace?.durationMs ?? 0), 0);

  function toggleJson(callId: string) {
    setOpenJsonIds((prev) => ({ ...prev, [callId]: !prev[callId] }));
  }

  return (
    <div className="mt-2 rounded-2xl border border-[#e3cef2]/90 bg-white/75 backdrop-blur-md overflow-hidden shadow-[0_8px_22px_-16px_rgba(91,33,182,0.3)]">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2.5 px-3 py-2 text-left hover:bg-[#faf2ff]/80 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {runningCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 text-[#9333ea] animate-spin shrink-0" />
          ) : (
            <Wrench className="h-3.5 w-3.5 text-[#8b38b5] shrink-0" />
          )}
          <span className="text-[11.5px] font-semibold text-[#311844] truncate">
            MCP Trace · {items.length} call{items.length === 1 ? '' : 's'}
          </span>
          {totalMs > 0 && (
            <span className="hidden sm:inline font-mono text-[10.5px] text-[#7c5c94] tabular-nums shrink-0">
              {totalMs} ms
            </span>
          )}
          {runningCount > 0 && (
            <span className="rounded-md bg-purple-100 px-1.5 py-0.5 text-[10px] font-semibold text-purple-900 shrink-0">
              running
            </span>
          )}
          {failedCount > 0 && (
            <span className="rounded-md bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 shrink-0">
              {failedCount} blocked
            </span>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#7c5c94] shrink-0">
          <span className="hidden sm:inline">{expanded ? 'Hide' : 'Inspect'}</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-[#eeddfa] divide-y divide-[#f2e7fa] bg-[#fdf9ff]/90">
          {items.map((item) => {
            const trace = item.trace;
            const isOk = trace ? trace.ok : null;
            const inputJson = formatCompactJson(trace?.inputSummary ?? item.inputSummary);
            const resultJson = formatCompactJson(trace?.resultSummary);
            const hasJson = Boolean(inputJson || resultJson);
            const isJsonOpen = Boolean(openJsonIds[item.callId]) || defaultExpanded;

            return (
              <div key={item.callId} className="px-3 py-2.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.status === 'running' ? (
                      <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                    ) : isOk ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                    )}
                    <span className="font-mono text-[11.5px] font-semibold text-[#2a153a] truncate">
                      {item.toolName}
                    </span>
                    <span className="hidden sm:inline text-[11px] text-[#7c5c94] truncate">
                      · {TOOL_LABELS[item.toolName] ?? 'MCP Tool'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[10.5px] font-mono text-[#7c5c94] shrink-0">
                    {trace?.durationMs !== undefined && (
                      <span className="tabular-nums">{trace.durationMs} ms</span>
                    )}
                    <span
                      className={`font-semibold uppercase ${
                        item.status === 'running'
                          ? 'text-amber-700'
                          : isOk
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                      }`}
                    >
                      {item.status === 'running' ? 'running' : isOk ? 'verified' : 'blocked'}
                    </span>
                    {hasJson && !defaultExpanded && (
                      <button
                        type="button"
                        onClick={() => toggleJson(item.callId)}
                        className="rounded-md border border-[#e0c8f2] bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#6b21a8] hover:bg-[#f6ebfe] cursor-pointer"
                      >
                        {isJsonOpen ? 'Hide JSON' : 'JSON'}
                      </button>
                    )}
                  </div>
                </div>

                {trace?.errorMessage && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900">
                    {trace.errorCode ? (
                      <span className="font-mono font-semibold mr-1.5">[{trace.errorCode}]</span>
                    ) : null}
                    {trace.errorMessage}
                  </div>
                )}

                {hasJson && isJsonOpen && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {inputJson && (
                      <div className="rounded-xl border border-[#e8d6f5] bg-white p-2.5 min-w-0">
                        <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#7a5b94] mb-1">
                          <Terminal className="h-3 w-3" />
                          Input
                        </div>
                        <pre className="font-mono text-[10.5px] text-[#3a1f52] whitespace-pre-wrap break-words leading-relaxed">
                          {inputJson}
                        </pre>
                      </div>
                    )}
                    {resultJson && (
                      <div className="rounded-xl border border-[#e8d6f5] bg-white p-2.5 min-w-0">
                        <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#7a5b94] mb-1">
                          <Terminal className="h-3 w-3" />
                          Output
                        </div>
                        <pre className="font-mono text-[10.5px] text-[#3a1f52] whitespace-pre-wrap break-words leading-relaxed">
                          {resultJson}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
