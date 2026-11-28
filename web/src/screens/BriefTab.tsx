import React from 'react';
import type { BoardTask, PlanFile } from '../types';

interface BriefTabProps {
  activeProject: string | null;
  missionSummary: string;
  tasks: BoardTask[];
  plan: PlanFile | null;
}

export const BriefTab: React.FC<BriefTabProps> = ({
  activeProject,
  missionSummary,
  tasks,
  plan,
}) => {
  // Live phase chip derived strictly from tasks (no tasks -> no chip!)
  let phaseChip: null | { label: string; cls: string } = null;
  if (tasks.length > 0) {
    const allDone = tasks.every((t) => t.status === 'done');
    const allVerified = tasks.every((t) => t.status === 'done' && Boolean(t.verified));
    if (!allDone) {
      phaseChip = { label: 'executing', cls: 'bg-amber-500/20 border-amber-400/50 text-amber-200' };
    } else if (!allVerified) {
      phaseChip = { label: 'validation', cls: 'bg-sky-500/20 border-sky-400/50 text-sky-200' };
    } else {
      phaseChip = { label: 'ready', cls: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200' };
    }
  }

  return (
    <div className="max-w-3xl rounded-lg bg-[#12101d] border border-slate-800 p-5 space-y-4">
      <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h2 className="font-mono font-bold text-base text-white">
            {activeProject ? `Project Brief — ${activeProject}` : 'Project Brief'}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Live status computed directly from .satoru/projects/
          </p>
        </div>
        {phaseChip && (
          <span
            data-testid="brief-phase-chip"
            className={`px-2.5 py-1 rounded border font-mono text-xs uppercase ${phaseChip.cls}`}
          >
            {phaseChip.label}
          </span>
        )}
      </div>

      <div className="space-y-2 text-sm text-slate-200 leading-relaxed">
        {missionSummary ? (
          <p className="whitespace-pre-wrap">{missionSummary}</p>
        ) : plan?.scope ? (
          <p>{plan.scope}</p>
        ) : (
          <p className="font-mono text-xs text-slate-500">
            No mission summary written yet in mission.json.
          </p>
        )}
      </div>
    </div>
  );
};
