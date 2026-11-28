import React from 'react';
import { Check, AlertTriangle } from 'lucide-react';
import { SPRITES } from '../officeAssets';
import type { BoardTask } from '../types';

interface TasksTabProps {
  tasks: BoardTask[];
  activeProject: string | null;
  onRefresh: () => void;
}

const COLUMNS: Array<{ key: BoardTask['status']; label: string }> = [
  { key: 'planned', label: 'Planned' },
  { key: 'in-progress', label: 'In Progress' },
  { key: 'review', label: 'Review' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done' },
];

export const TasksTab: React.FC<TasksTabProps> = ({ tasks, activeProject, onRefresh }) => {
  const updateTask = async (id: string, patch: { status?: BoardTask['status']; verified?: boolean }) => {
    await fetch('/api/tasks/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    });
    onRefresh();
  };

  if (!activeProject) {
    return (
      <div className="p-8 text-center font-mono text-xs text-slate-500">
        Load a project in the Projects tab to inspect live tasks.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3 h-full">
      {COLUMNS.map((col) => {
        const items = tasks.filter((t) => t.status === col.key);
        return (
          <div key={col.key} className="rounded-lg bg-[#12101d] border border-slate-800 flex flex-col min-h-[260px]">
            <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between font-mono text-xs">
              <span className="font-bold text-slate-200">{col.label}</span>
              <span className="text-slate-500">{items.length}</span>
            </div>
            <div className="p-2 space-y-2 flex-1 overflow-y-auto">
              {items.map((t) => (
                <div key={t.id} className="p-2.5 rounded bg-[#0b0a12] border border-slate-800 space-y-2 text-xs">
                  <div className="flex items-start gap-2">
                    <img
                      src={SPRITES[t.owner]?.portrait}
                      alt={t.owner}
                      className="w-7 h-7 rounded border bg-[#161325] shrink-0"
                      style={{ imageRendering: 'pixelated', borderColor: SPRITES[t.owner]?.colour }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-white leading-snug">{t.title}</div>
                      <div className="text-[10px] font-mono text-slate-400">@{t.owner}</div>
                    </div>
                  </div>

                  {col.key === 'done' && (
                    <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                      {t.verified ? (
                        <span className="text-[11px] font-mono text-emerald-400 inline-flex items-center gap-1">
                          <Check className="w-3 h-3" /> ✓ verified
                        </span>
                      ) : (
                        <span className="text-[11px] font-mono text-amber-300 inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> ⚠ unverified
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => updateTask(t.id, { verified: !t.verified })}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                      >
                        {t.verified ? 'Unverify' : 'Verify'}
                      </button>
                    </div>
                  )}

                  <select
                    value={t.status}
                    onChange={(e) => updateTask(t.id, { status: e.target.value as BoardTask['status'] })}
                    className="w-full px-1.5 py-1 rounded bg-[#141122] border border-slate-800 font-mono text-[10px] text-slate-300"
                  >
                    {COLUMNS.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};
