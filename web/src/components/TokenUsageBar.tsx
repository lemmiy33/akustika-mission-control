import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  Gauge,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AvailableModel,
  ModelTokenUsage,
  ModelsOverview,
  QuotaBucket,
  TokenUsage,
} from '../types';

interface TokenUsageBarProps {
  usage: TokenUsage | null;
  claudeRunning?: boolean;
  onRefresh?: () => void;
}

type PanelTab = 'usage' | 'switch';

interface SwitchResultState {
  kind: 'injected' | 'not-injected' | 'error';
  message: string;
  command?: string;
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

function sumModelTokens(m: Pick<
  ModelTokenUsage,
  'totalInputTokens' | 'totalCacheReadTokens' | 'totalCacheCreationTokens' | 'totalOutputTokens'
>): number {
  return (
    (m.totalInputTokens ?? 0) +
    (m.totalCacheReadTokens ?? 0) +
    (m.totalCacheCreationTokens ?? 0) +
    (m.totalOutputTokens ?? 0)
  );
}

function contextColors(pct: number): { bar: string; text: string } {
  if (pct >= 85) return { bar: '#ef4444', text: 'text-red-300' };
  if (pct >= 60) return { bar: '#f59e0b', text: 'text-amber-300' };
  return { bar: 'var(--ui-accent)', text: 'text-slate-200' };
}

function quotaColors(bucket: QuotaBucket): { bar: string; text: string; pct: number } {
  const raw = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction : 0;
  const clamped = Math.max(0, Math.min(1, raw));
  const pct = Math.round(clamped * 100);
  if (bucket.disabled) {
    return { bar: '#64748b', text: 'text-slate-500', pct };
  }
  if (pct > 40) {
    return { bar: '#10b981', text: 'text-emerald-300', pct };
  }
  if (pct >= 15) {
    return { bar: '#f59e0b', text: 'text-amber-300', pct };
  }
  return { bar: '#ef4444', text: 'text-red-300', pct };
}

function formatResetTime(resetTime: string | null): { label: string; title: string } | null {
  if (!resetTime) return null;
  const targetMs = Date.parse(resetTime);
  if (Number.isNaN(targetMs)) return null;
  const title = new Date(targetMs).toLocaleString();
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) {
    return { label: 'resetting soon', title };
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) {
    return { label: 'in <1m', title };
  }
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) {
    return { label: hours > 0 ? `in ${days}d ${hours}h` : `in ${days}d`, title };
  }
  if (hours > 0) {
    return { label: mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`, title };
  }
  return { label: `in ${mins}m`, title };
}

export const TokenUsageBar: React.FC<TokenUsageBarProps> = ({
  usage,
  claudeRunning = false,
  onRefresh,
}) => {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<PanelTab>('usage');
  const [overview, setOverview] = useState<ModelsOverview | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [switchingModel, setSwitchingModel] = useState<string | null>(null);
  const [switchStatus, setSwitchStatus] = useState<SwitchResultState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const fetchSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const hasUsage = Boolean(usage && usage.steps > 0);
  const contextTokens = usage?.contextTokens ?? 0;
  const contextWindow = usage?.contextWindow || 200_000;
  const pct = hasUsage ? Math.min(100, Math.max(0, (contextTokens / contextWindow) * 100)) : 0;
  const { bar: barColor, text: textTone } = contextColors(pct);

  const inputTokens = usage?.totalInputTokens ?? 0;
  const cacheReadTokens = usage?.totalCacheReadTokens ?? 0;
  const cacheCreationTokens = usage?.totalCacheCreationTokens ?? 0;
  const cacheTokens = cacheReadTokens + cacheCreationTokens;
  const outputTokens = usage?.totalOutputTokens ?? 0;
  const totalSessionTokens = usage?.totalTokens ?? (usage ? sumModelTokens(usage) : 0);
  const subagentTokens = usage?.subagentTokens ?? 0;
  const transcriptCount = usage?.transcriptCount ?? 0;

  const inShare = totalSessionTokens > 0 ? (inputTokens / totalSessionTokens) * 100 : 0;
  const cacheShare = totalSessionTokens > 0 ? (cacheTokens / totalSessionTokens) * 100 : 0;
  const outShare = totalSessionTokens > 0 ? (outputTokens / totalSessionTokens) * 100 : 0;

  const fetchModels = useCallback(async (forceRefresh: boolean) => {
    const seq = ++fetchSeqRef.current;
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoadingModels(true);
    }
    setModelsError(null);
    try {
      const url = forceRefresh ? '/api/models?refresh=1' : '/api/models';
      const res = await fetch(url);
      if (seq !== fetchSeqRef.current) return;
      if (!res.ok) {
        let msg = `Failed to load models (HTTP ${res.status})`;
        try {
          const errData = (await res.json()) as { error?: string };
          if (errData?.error) msg = errData.error;
        } catch {
          // ignore non-json error body
        }
        setModelsError(msg);
        return;
      }
      const data = (await res.json()) as ModelsOverview;
      if (seq !== fetchSeqRef.current) return;
      setOverview(data);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setModelsError(err instanceof Error ? err.message : 'Unable to reach /api/models');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoadingModels(false);
        setRefreshing(false);
      }
    }
  }, []);

  // Lazily fetch models overview whenever the panel opens
  useEffect(() => {
    if (open) {
      fetchModels(false);
    }
  }, [open, fetchModels]);

  // Close panel on outside click or Escape key
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleRefresh = useCallback(() => {
    fetchModels(true);
    onRefresh?.();
  }, [fetchModels, onRefresh]);

  const handleCopyCommand = useCallback(async (command: string, key: string) => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = command;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        return;
      }
    }
    setCopiedKey(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
  }, []);

  const handleSwitchModel = useCallback(
    async (modelId: string) => {
      if (switchingModel !== null) return;
      setSwitchingModel(modelId);
      setSwitchStatus(null);
      const fallbackCmd = `/model ${modelId}`;
      try {
        const res = await fetch('/api/models/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelId }),
        });
        let data: {
          ok?: boolean;
          model?: string;
          command?: string;
          terminalBridge?: { injected: boolean; reason?: string };
          error?: string;
        } = {};
        try {
          data = await res.json();
        } catch {
          // ignore parse error
        }

        if (!res.ok || !data.ok) {
          setSwitchStatus({
            kind: 'error',
            message: data.error || `Model switch failed (HTTP ${res.status})`,
            command: data.command || fallbackCmd,
          });
          return;
        }

        const cmd = data.command || fallbackCmd;
        if (data.terminalBridge?.injected) {
          setSwitchStatus({
            kind: 'injected',
            message: `Sent "${cmd}" to the live terminal.`,
            command: cmd,
          });
          onRefresh?.();
        } else {
          setSwitchStatus({
            kind: 'not-injected',
            message:
              data.terminalBridge?.reason ||
              'No live agent CLI attached to embedded terminal. Copy and run the command manually.',
            command: cmd,
          });
        }
      } catch (err) {
        setSwitchStatus({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Network error while switching model',
          command: fallbackCmd,
        });
      } finally {
        setSwitchingModel(null);
      }
    },
    [onRefresh, switchingModel]
  );

  // Map model ID -> human-readable label when available
  const modelLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of overview?.models ?? []) {
      map.set(m.id, m.label);
    }
    return map;
  }, [overview?.models]);

  const activeModelId = usage?.model ?? null;
  const activeModelLabel = activeModelId
    ? modelLabelMap.get(activeModelId) || activeModelId
    : 'No active model';

  // Per-model session usage sorted: active model first, then highest cumulative total
  const perModelEntries = useMemo<ModelTokenUsage[]>(() => {
    const record = usage?.byModel;
    if (!record) return [];
    const list = Object.values(record).filter((m) => Boolean(m && m.model));
    return list.sort((a, b) => {
      const aActive = activeModelId && a.model === activeModelId ? 1 : 0;
      const bActive = activeModelId && b.model === activeModelId ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      const totalDiff = sumModelTokens(b) - sumModelTokens(a);
      if (totalDiff !== 0) return totalDiff;
      if (b.steps !== a.steps) return b.steps - a.steps;
      return a.model.localeCompare(b.model);
    });
  }, [usage?.byModel, activeModelId]);

  // Combined available models (overview.models + any session-only models from usage.byModel)
  const allModels = useMemo<AvailableModel[]>(() => {
    const list: AvailableModel[] = [];
    const seen = new Set<string>();
    for (const m of overview?.models ?? []) {
      if (!m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      list.push(m);
    }
    if (usage?.byModel) {
      for (const m of Object.values(usage.byModel)) {
        if (!m?.model || seen.has(m.model)) continue;
        seen.add(m.model);
        list.push({
          id: m.model,
          label: m.model,
          group: 'Session Models',
          source: 'session',
        });
      }
    }
    return list;
  }, [overview?.models, usage?.byModel]);

  const groupedSwitchModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? allModels.filter(
          (m) =>
            m.label.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q) ||
            (m.group || '').toLowerCase().includes(q)
        )
      : allModels;

    const groups = new Map<string, AvailableModel[]>();
    for (const m of filtered) {
      const groupName = m.group?.trim() || 'Other Models';
      const bucket = groups.get(groupName);
      if (bucket) {
        bucket.push(m);
      } else {
        groups.set(groupName, [m]);
      }
    }
    return Array.from(groups.entries());
  }, [allModels, searchQuery]);

  const triggerTitle = hasUsage
    ? `All tokens: ${formatNumber(totalSessionTokens)} (In: ${formatNumber(inputTokens)} · Cache: ${formatNumber(cacheTokens)} · Out: ${formatNumber(outputTokens)}) · Context: ${formatNumber(contextTokens)} / ${formatNumber(contextWindow)} (${pct.toFixed(1)}%)`
    : 'Inspect model usage, quota, and switch model';

  return (
    <div ref={rootRef} data-testid="token-usage-bar" className="relative">
      {/* Compact Top-HUD Trigger */}
      <button
        type="button"
        data-testid="token-usage-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-2 px-2 py-1 rounded bg-slate-900/90 border text-[11px] font-mono select-none cursor-pointer transition ${
          open ? 'border-slate-600 bg-[#1b172b]' : 'border-slate-800 hover:border-slate-700'
        }`}
        style={open ? { borderColor: 'var(--ui-accent)' } : undefined}
        title={triggerTitle}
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
        {hasUsage && (
          <span className="border-l border-slate-700/80 pl-2 flex items-center gap-1.5">
            <span
              className="w-10 h-1.5 rounded-full bg-slate-800 overflow-hidden hidden sm:flex shrink-0"
              aria-hidden="true"
            >
              {inShare > 0 && (
                <span
                  className="h-full"
                  style={{ width: `${inShare}%`, backgroundColor: '#a78bfa' }}
                />
              )}
              {cacheShare > 0 && (
                <span
                  className="h-full"
                  style={{ width: `${cacheShare}%`, backgroundColor: '#38bdf8' }}
                />
              )}
              {outShare > 0 && (
                <span
                  className="h-full"
                  style={{ width: `${outShare}%`, backgroundColor: '#34d399' }}
                />
              )}
            </span>
            <span
              data-testid="token-usage-all"
              className="text-white font-semibold whitespace-nowrap"
            >
              All {formatCompact(totalSessionTokens)}
            </span>
            <span className="hidden 2xl:inline-flex items-center gap-1.5 text-[10px] text-slate-400 whitespace-nowrap">
              <span>
                in <span className="text-violet-300">{formatCompact(inputTokens)}</span>
              </span>
              <span>·</span>
              <span>
                cache <span className="text-sky-300">{formatCompact(cacheTokens)}</span>
              </span>
              <span>·</span>
              <span>
                out <span className="text-emerald-300">{formatCompact(outputTokens)}</span>
              </span>
            </span>
          </span>
        )}
        <ChevronDown
          className={`w-3 h-3 shrink-0 text-slate-400 transition-transform duration-150 ${
            open ? 'rotate-180 text-slate-200' : ''
          }`}
        />
      </button>

      {/* Interactive Popover Panel */}
      {open && (
        <div
          data-testid="token-usage-panel"
          role="dialog"
          aria-label="Model usage and switcher"
          className="absolute right-0 top-full mt-1.5 z-50 w-[380px] sm:w-[420px] max-w-[calc(100vw-1rem)] max-h-[80vh] flex flex-col rounded-lg bg-[#141122] border border-slate-700 shadow-2xl text-[11px] font-mono text-slate-300 overflow-hidden"
        >
          {/* Header + Actions */}
          <div className="shrink-0 px-3 pt-2.5 pb-2 bg-[#191529] border-b border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Cpu className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ui-accent)' }} />
                <span className="font-bold text-xs text-white truncate">Models &amp; Usage</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={refreshing || loadingModels}
                  title="Refresh usage & quota"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0b0a12] border border-slate-800 hover:border-slate-600 text-slate-300 hover:text-white disabled:opacity-50 transition cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${refreshing || loadingModels ? 'animate-spin' : ''}`}
                  />
                  <span className="text-[10px]">Refresh</span>
                </button>
                <button
                  type="button"
                  aria-label="Close models panel"
                  onClick={() => setOpen(false)}
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Panel Tabs */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="token-tab-usage"
                onClick={() => setActiveTab('usage')}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] transition cursor-pointer ${
                  activeTab === 'usage'
                    ? 'bg-[#0b0a12] text-white font-semibold'
                    : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
                }`}
                style={activeTab === 'usage' ? { borderColor: 'var(--ui-accent)' } : undefined}
              >
                <Layers className="w-3 h-3 shrink-0" />
                <span>All Models Usage</span>
              </button>
              <button
                type="button"
                data-testid="token-tab-switch"
                onClick={() => setActiveTab('switch')}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] transition cursor-pointer ${
                  activeTab === 'switch'
                    ? 'bg-[#0b0a12] text-white font-semibold'
                    : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
                }`}
                style={activeTab === 'switch' ? { borderColor: 'var(--ui-accent)' } : undefined}
              >
                <ArrowRightLeft className="w-3 h-3 shrink-0" />
                <span>Switch Model</span>
              </button>
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
            {activeTab === 'usage' ? (
              <>
                {/* 1. Active Session Overview */}
                <section className="rounded-md bg-[#0b0a12] border border-slate-800 p-2.5 space-y-2">
                  <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Active Session
                    </span>
                    <div className="text-right min-w-0">
                      <div className="text-white font-semibold truncate max-w-[230px]" title={activeModelId ?? undefined}>
                        {activeModelLabel}
                      </div>
                      {activeModelId && activeModelLabel !== activeModelId && (
                        <div className="text-[10px] text-slate-500 truncate max-w-[230px]">
                          {activeModelId}
                        </div>
                      )}
                    </div>
                  </div>

                  {!hasUsage ? (
                    <p className="text-slate-400 text-[10px] leading-relaxed">
                      Waiting for real model turn telemetry from Claude Code or Antigravity hooks.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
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
                      </div>

                      <div className="pt-1.5 border-t border-slate-800/70 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                            All Tokens Breakdown
                          </span>
                          <span
                            className="text-white font-semibold"
                            title={formatNumber(totalSessionTokens)}
                          >
                            {formatNumber(totalSessionTokens)}{' '}
                            <span className="text-slate-400 font-normal">
                              ({formatCompact(totalSessionTokens)})
                            </span>
                          </span>
                        </div>
                        <div
                          className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden flex"
                          aria-hidden="true"
                        >
                          {inShare > 0 && (
                            <div
                              className="h-full"
                              style={{ width: `${inShare}%`, backgroundColor: '#a78bfa' }}
                            />
                          )}
                          {cacheShare > 0 && (
                            <div
                              className="h-full"
                              style={{ width: `${cacheShare}%`, backgroundColor: '#38bdf8' }}
                            />
                          )}
                          {outShare > 0 && (
                            <div
                              className="h-full"
                              style={{ width: `${outShare}%`, backgroundColor: '#34d399' }}
                            />
                          )}
                        </div>
                        <div className="space-y-1 pt-0.5">
                          <div className="flex justify-between">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full inline-block"
                                style={{ backgroundColor: '#a78bfa' }}
                              />
                              Input
                            </span>
                            <span className="text-violet-200">{formatNumber(inputTokens)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full inline-block"
                                style={{ backgroundColor: '#38bdf8' }}
                              />
                              Cache read
                            </span>
                            <span className="text-sky-300">{formatNumber(cacheReadTokens)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full inline-block opacity-70"
                                style={{ backgroundColor: '#38bdf8' }}
                              />
                              Cache creation
                            </span>
                            <span className="text-sky-200">
                              {formatNumber(cacheCreationTokens)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full inline-block"
                                style={{ backgroundColor: '#34d399' }}
                              />
                              Output
                            </span>
                            <span className="text-emerald-300">{formatNumber(outputTokens)}</span>
                          </div>
                          {subagentTokens > 0 && (
                            <div className="flex justify-between pt-1 border-t border-slate-800/60">
                              <span className="text-slate-400">Subagents included</span>
                              <span className="text-amber-300">{formatNumber(subagentTokens)}</span>
                            </div>
                          )}
                          <div className="flex justify-between text-[10px] text-slate-500 pt-0.5">
                            <span>
                              {transcriptCount > 1
                                ? `Model steps (${transcriptCount} transcripts)`
                                : 'Model steps'}
                            </span>
                            <span>{usage?.steps ?? 0}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                {/* 2. Per-Model Session Usage */}
                <section className="rounded-md bg-[#0b0a12] border border-slate-800 p-2.5 space-y-2">
                  <div className="flex items-center justify-between border-b border-slate-800/80 pb-1.5">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Per-Model Session Usage
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {perModelEntries.length}{' '}
                      {perModelEntries.length === 1 ? 'model' : 'models'}
                    </span>
                  </div>

                  {perModelEntries.length === 0 ? (
                    <p className="text-slate-400 text-[10px] leading-relaxed">
                      No per-model turns recorded in this session yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {perModelEntries.map((entry) => {
                        const isActive = Boolean(activeModelId && entry.model === activeModelId);
                        const label = modelLabelMap.get(entry.model) || entry.model;
                        const entryWin = entry.contextWindow || 200_000;
                        const entryPct = Math.min(
                          100,
                          Math.max(0, (entry.contextTokens / entryWin) * 100)
                        );
                        const entryColors = contextColors(entryPct);
                        const entryTotal = sumModelTokens(entry);
                        const entryCache =
                          (entry.totalCacheReadTokens ?? 0) + (entry.totalCacheCreationTokens ?? 0);

                        return (
                          <div
                            key={entry.model}
                            className={`rounded p-2 border space-y-1.5 ${
                              isActive
                                ? 'bg-[#171329] border-slate-700'
                                : 'bg-[#110e1c] border-slate-800/80'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className="text-white font-semibold truncate"
                                  title={entry.model}
                                >
                                  {label}
                                </span>
                                {isActive && (
                                  <span
                                    className="shrink-0 px-1.5 py-0.5 rounded text-[9px] uppercase tracking-wide font-semibold text-white"
                                    style={{ backgroundColor: 'var(--ui-accent)' }}
                                  >
                                    Active
                                  </span>
                                )}
                              </div>
                              <span className="shrink-0 text-[10px] text-slate-400">
                                {entry.steps} {entry.steps === 1 ? 'step' : 'steps'}
                              </span>
                            </div>

                            {label !== entry.model && (
                              <div className="text-[10px] text-slate-500 truncate">
                                {entry.model}
                              </div>
                            )}

                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{
                                    width: `${Math.max(entry.contextTokens > 0 ? 2 : 0, entryPct)}%`,
                                    backgroundColor: entryColors.bar,
                                  }}
                                />
                              </div>
                              <span className={`text-[10px] shrink-0 ${entryColors.text}`}>
                                {formatCompact(entry.contextTokens)}/{formatCompact(entryWin)} (
                                {Math.round(entryPct)}%)
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
                              <span>
                                in <span className="text-slate-200">{formatCompact(entry.totalInputTokens)}</span>
                              </span>
                              <span>·</span>
                              <span>
                                cache <span className="text-sky-300">{formatCompact(entryCache)}</span>
                              </span>
                              <span>·</span>
                              <span>
                                out <span className="text-emerald-300">{formatCompact(entry.totalOutputTokens)}</span>
                              </span>
                              <span>·</span>
                              <span className="ml-auto">
                                total{' '}
                                <span className="text-white font-semibold">
                                  {formatCompact(entryTotal)}
                                </span>
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* 3. Account Quota (All Model Groups) */}
                <section className="rounded-md bg-[#0b0a12] border border-slate-800 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Account Quota
                    </span>
                    {overview?.quotaDescription && (
                      <span
                        className="text-[10px] text-slate-500 truncate max-w-[200px]"
                        title={overview.quotaDescription}
                      >
                        {overview.quotaDescription}
                      </span>
                    )}
                  </div>

                  {loadingModels && !overview ? (
                    <div className="flex items-center gap-2 py-2 text-slate-400 text-[10px]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Loading account quota...</span>
                    </div>
                  ) : modelsError || (overview && !overview.available) ? (
                    <div className="flex items-start gap-2 p-2 rounded bg-slate-900/80 border border-slate-800 text-[10px] text-slate-400 leading-relaxed">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400 mt-0.5" />
                      <span>
                        {modelsError ||
                          overview?.error ||
                          'Account quota data is currently unavailable.'}
                      </span>
                    </div>
                  ) : !overview || overview.quotaGroups.length === 0 ? (
                    <p className="text-slate-400 text-[10px] leading-relaxed">
                      No account quota groups reported.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {overview.quotaGroups.map((group) => (
                        <div
                          key={group.name}
                          className="rounded bg-[#110e1c] border border-slate-800/80 p-2 space-y-2"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-white font-semibold truncate">{group.name}</span>
                            {group.description && (
                              <span
                                className="text-[10px] text-slate-500 truncate max-w-[180px]"
                                title={group.description}
                              >
                                {group.description}
                              </span>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            {group.buckets.map((bucket) => {
                              const { bar, text, pct: remPct } = quotaColors(bucket);
                              const resetInfo = formatResetTime(bucket.resetTime);

                              return (
                                <div key={bucket.id || bucket.name} className="space-y-1">
                                  <div className="flex items-center justify-between gap-2 text-[10px]">
                                    <span
                                      className="text-slate-300 truncate"
                                      title={bucket.description || bucket.name}
                                    >
                                      {bucket.window || bucket.name}
                                    </span>
                                    <div className="flex items-center gap-2 shrink-0">
                                      {resetInfo && (
                                        <span
                                          className="inline-flex items-center gap-1 text-slate-500"
                                          title={`Resets ${resetInfo.title}`}
                                        >
                                          <Clock className="w-2.5 h-2.5" />
                                          {resetInfo.label}
                                        </span>
                                      )}
                                      <span className={`font-semibold ${text}`}>
                                        {bucket.disabled ? 'Disabled' : `${remPct}%`}
                                      </span>
                                    </div>
                                  </div>
                                  <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                    <div
                                      className="h-full rounded-full transition-all duration-300"
                                      style={{
                                        width: bucket.disabled ? '100%' : `${remPct}%`,
                                        backgroundColor: bar,
                                        opacity: bucket.disabled ? 0.35 : 1,
                                      }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            ) : (
              /* Tab 2: Switch Model */
              <>
                {/* Honest CLI Status Strip */}
                <div
                  className={`flex items-start gap-2 px-2.5 py-2 rounded-md border text-[10px] leading-relaxed ${
                    claudeRunning
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                  }`}
                >
                  <Terminal className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {claudeRunning
                      ? 'Agent CLI live — click Switch to run /model in terminal'
                      : 'No live agent CLI in embedded terminal — launch Antigravity/Claude or copy /model command'}
                  </span>
                </div>

                {/* Switch Status Banner */}
                {switchStatus && (
                  <div
                    data-testid="model-switch-status"
                    className={`flex items-start justify-between gap-2 px-2.5 py-2 rounded-md border text-[10px] leading-relaxed ${
                      switchStatus.kind === 'injected'
                        ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200'
                        : switchStatus.kind === 'not-injected'
                        ? 'bg-amber-500/15 border-amber-500/45 text-amber-200'
                        : 'bg-red-500/15 border-red-500/45 text-red-200'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div>{switchStatus.message}</div>
                      {switchStatus.kind === 'not-injected' && switchStatus.command && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyCommand(switchStatus.command!, 'banner-command')
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0b0a12] border border-amber-400/50 text-amber-100 hover:bg-amber-500/20 transition cursor-pointer"
                        >
                          {copiedKey === 'banner-command' ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-300" />
                              <span>Copied {switchStatus.command}</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy {switchStatus.command}</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label="Dismiss status"
                      onClick={() => setSwitchStatus(null)}
                      className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* Search / Filter Input */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter models by name or ID..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-md bg-[#0b0a12] border border-slate-800 focus:border-slate-600 focus:outline-none text-[11px] text-white placeholder:text-slate-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Grouped Models List */}
                {loadingModels && allModels.length === 0 ? (
                  <div className="flex items-center gap-2 py-4 justify-center text-slate-400 text-[10px]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading available models...</span>
                  </div>
                ) : groupedSwitchModels.length === 0 ? (
                  <div className="rounded-md bg-[#0b0a12] border border-slate-800 p-3 text-center text-[10px] text-slate-400">
                    {searchQuery.trim()
                      ? `No models matching "${searchQuery.trim()}".`
                      : modelsError || overview?.error || 'No models available to switch.'}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {groupedSwitchModels.map(([groupName, models]) => (
                      <div key={groupName} className="space-y-1.5">
                        <div className="flex items-center justify-between px-0.5">
                          <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                            {groupName}
                          </span>
                          <span className="text-[10px] text-slate-500">{models.length}</span>
                        </div>
                        <div className="space-y-1">
                          {models.map((m) => {
                            const isActive = Boolean(activeModelId && activeModelId === m.id);
                            const sessionEntry = usage?.byModel?.[m.id];
                            const sessionTotal = sessionEntry ? sumModelTokens(sessionEntry) : 0;
                            const cmd = `/model ${m.id}`;
                            const isSwitchingThis = switchingModel === m.id;
                            const isCopied = copiedKey === `model:${m.id}`;

                            return (
                              <div
                                key={m.id}
                                className={`flex items-center justify-between gap-2 p-2 rounded-md border transition ${
                                  isActive
                                    ? 'bg-[#19142c] border-slate-700'
                                    : 'bg-[#0b0a12] border-slate-800 hover:border-slate-700'
                                }`}
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className="text-white font-semibold truncate"
                                      title={m.label}
                                    >
                                      {m.label}
                                    </span>
                                    {isActive && (
                                      <span
                                        className="shrink-0 px-1.5 py-0.5 rounded text-[9px] uppercase tracking-wide font-semibold text-white"
                                        style={{ backgroundColor: 'var(--ui-accent)' }}
                                      >
                                        Active
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
                                    <span className="text-slate-500 truncate max-w-[180px]" title={m.id}>
                                      {m.id}
                                    </span>
                                    {sessionEntry && (
                                      <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 whitespace-nowrap">
                                        {formatCompact(sessionTotal)} tok · {sessionEntry.steps}s
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleCopyCommand(cmd, `model:${m.id}`)}
                                    title={`Copy ${cmd}`}
                                    aria-label={`Copy command ${cmd}`}
                                    className="p-1.5 rounded bg-slate-900/90 border border-slate-800 hover:border-slate-600 text-slate-400 hover:text-slate-100 transition cursor-pointer"
                                  >
                                    {isCopied ? (
                                      <Check className="w-3 h-3 text-emerald-300" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={switchingModel !== null}
                                    onClick={() => handleSwitchModel(m.id)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 bg-[#1b172b] border-slate-700 hover:border-violet-400 text-white"
                                  >
                                    {isSwitchingThis ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>Switching</span>
                                      </>
                                    ) : (
                                      <span>Switch</span>
                                    )}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
