import React, { useCallback, useEffect, useState } from 'react';
import card from '../card.generated.json';
import type { ProjectInfo, TelemetryEvent } from '../types';

interface TimelineTabProps {
  projects: ProjectInfo[];
  pageSize?: number;
}

const EVENT_TYPES = [
  'session_start',
  'session_end',
  'prompt',
  'idle',
  'spawn',
  'done',
  'file_touch',
  'command',
  'stage',
  'note',
];

function localDayHeader(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Unknown day';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const TimelineTab: React.FC<TimelineTabProps> = ({ projects, pageSize = 50 }) => {
  const [items, setItems] = useState<TelemetryEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [projectFilter, setProjectFilter] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [loading, setLoading] = useState(false);

  const loadPage = useCallback(
    async (cursor?: string | null) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ limit: String(pageSize) });
        if (projectFilter) params.set('project', projectFilter);
        if (memberFilter) params.set('agent', memberFilter);
        if (typeFilter) params.set('type', typeFilter);
        if (cursor) params.set('cursor', cursor);

        const res = await fetch(`/api/events/recent?${params.toString()}`);
        const data = await res.json();
        const incoming: TelemetryEvent[] = Array.isArray(data.events) ? data.events : [];
        setItems((prev) => (cursor ? [...prev, ...incoming] : incoming));
        setNextCursor(data.nextCursor || null);
      } finally {
        setLoading(false);
      }
    },
    [pageSize, projectFilter, memberFilter, typeFilter]
  );

  useEffect(() => {
    loadPage(null);
  }, [loadPage]);

  // Group items by local day preserving newest-first order
  const groups: Array<{ day: string; events: TelemetryEvent[] }> = [];
  for (const ev of items) {
    const day = localDayHeader(ev.ts);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.events.push(ev);
    else groups.push({ day, events: [ev] });
  }

  return (
    <div className="max-w-4xl space-y-3">
      <div className="flex flex-wrap gap-2 bg-[#12101d] border border-slate-800 rounded-lg p-3 text-xs font-mono">
        <select
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="px-2 py-1 rounded bg-[#0b0a12] border border-slate-700 text-slate-200"
        >
          <option value="">All projects</option>
          <option value="__unattributed__">unattributed</option>
          {projects.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
        </select>

        <select
          value={memberFilter}
          onChange={(e) => setMemberFilter(e.target.value)}
          className="px-2 py-1 rounded bg-[#0b0a12] border border-slate-700 text-slate-200"
        >
          <option value="">All members</option>
          <option value="__unattributed__">unattributed</option>
          {card.team.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name} ({m.role})
            </option>
          ))}
        </select>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-2 py-1 rounded bg-[#0b0a12] border border-slate-700 text-slate-200"
        >
          <option value="">All event types</option>
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      {groups.length === 0 ? (
        <div className="p-8 text-center rounded-lg bg-[#12101d] border border-slate-800 font-mono text-xs text-slate-500">
          No matching events in the last 14 days.
        </div>
      ) : (
        groups.map((grp) => (
          <div key={grp.day} className="rounded-lg bg-[#12101d] border border-slate-800 overflow-hidden">
            <div className="px-4 py-2 border-b border-slate-800 bg-[#171426] font-mono font-bold text-xs text-slate-300">
              {grp.day}
            </div>
            <div className="divide-y divide-slate-800/70">
              {grp.events.map((ev, idx) => (
                <div key={`${ev.cursor || ev.ts}-${idx}`} className="px-4 py-2 text-xs font-mono flex items-center gap-3">
                  <span className="text-slate-500 shrink-0">
                    {new Date(Date.parse(ev.ts)).toLocaleTimeString([], { hour12: false })}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 shrink-0">
                    {ev.type}
                  </span>
                  <span className="text-violet-300 shrink-0">{ev.agent || 'unattributed'}</span>
                  <span className="text-slate-400 truncate flex-1">
                    {JSON.stringify(ev.payload)}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">
                    {ev.project || 'unattributed'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      {nextCursor && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            data-testid="load-older-btn"
            disabled={loading}
            onClick={() => loadPage(nextCursor)}
            className="px-4 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 font-mono text-xs text-white"
          >
            {loading ? 'Loading...' : 'Load older'}
          </button>
        </div>
      )}
    </div>
  );
};
