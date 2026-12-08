import React from 'react';
import { Gauge } from 'lucide-react';
import type { TokenUsage } from '../types';

interface TokenUsageBarProps {
  usage: TokenUsage | null;
}

function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) {
    const val = n / 1_000_000;
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const val = n / 1_000;
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)}k`;
  }
  return String(Math.round(n));
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString();
}

export const TokenUsageBar: React.FC<TokenUsageBarProps> = ({ usage }) => {
  const hasUsage = Boolean(usage && usage.steps > 0);
  const contextTokens = usage?.contextTokens ?? 0;
  const contextWindow = usage?.contextWindow || 200_000;
  const pct = hasUsage ? Math.min(100, Math.max(0, (contextTokens / contextWindow) * 100)) : 0;

  const barColor =
    pct >= 85 ? '#ef4444' : pct >= 60 ? '#f59e0b' : 'var(--ui-accent)';
  const textTone =
    pct >= 85 ? 'text-red-300' : pct >= 60 ? 'text-amber-300' : 'text-slate-200';

  const totalSessionTokens =
    (usage?.totalInputTokens ?? 0) +
    (usage?.totalCacheReadTokens ?? 0) +
    (usage?.totalCacheCreationTokens ?? 0) +
    (usage?.totalOutputTokens ?? 0);

  return (
    <div
      data-testid="token-usage-bar"
      className="relative group flex items-center gap-2 px-2 py-1 rounded bg-slate-900/90 border border-slate-800 hover:border-slate-700 text-[11px] font-mono select-none cursor-default"
    >
      <Gauge className="w-3.5 h-3.5 shrink-0 text-slate-400" />
      <div className="w-16 sm:w-20 h-1.5 rounded-full bg-slate-800 overflow-hidden shrink-0">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{
            width: hasUsage ? `${Math.max(2, pct)}%` : '0%',
            backgroundColor: barColor,
          }}
        />
      </div>
      <span className={`whitespace-nowrap ${hasUsage ? textTone : 'text-slate-500'}`}>
        {hasUsage
          ? `${formatCompact(contextTokens)}/${formatCompact(contextWindow)} (${Math.round(pct)}%)`
          : 'Tokens —'}
      </span>

      {/* Hover Breakdown Popover */}
      <div className="hidden group-hover:block absolute right-0 top-full mt-1.5 z-50 w-64 p-3 rounded-lg bg-[#141122] border border-slate-700 shadow-2xl text-[11px] font-mono text-slate-300">
        <div className="flex items-center justify-between border-b border-slate-800 pb-1.5 mb-2">
          <span className="font-bold text-white">Token Usage</span>
          <span className="text-[10px] text-slate-400 truncate max-w-[140px]">
            {usage?.model || 'No active model'}
          </span>
        </div>

        {!hasUsage ? (
          <p className="text-slate-400 text-[10px] leading-relaxed">
            Waiting for real model turn telemetry from Claude Code or Antigravity hooks.
          </p>
        ) : (
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-400">Context window</span>
              <span className={textTone}>
                {formatNumber(contextTokens)} / {formatCompact(contextWindow)} ({pct.toFixed(1)}%)
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${Math.max(2, pct)}%`, backgroundColor: barColor }}
              />
            </div>

            <div className="pt-1.5 border-t border-slate-800/80 space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Session input</span>
                <span>{formatNumber(usage?.totalInputTokens ?? 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Cache read</span>
                <span className="text-sky-300">{formatNumber(usage?.totalCacheReadTokens ?? 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Session output</span>
                <span className="text-emerald-300">{formatNumber(usage?.totalOutputTokens ?? 0)}</span>
              </div>
              <div className="flex justify-between pt-1 border-t border-slate-800/60">
                <span className="text-slate-400">Cumulative total</span>
                <span className="text-white font-semibold">{formatCompact(totalSessionTokens)}</span>
              </div>
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>Model steps</span>
                <span>{usage?.steps ?? 0}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
