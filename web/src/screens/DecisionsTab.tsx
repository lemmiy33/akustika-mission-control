import React from 'react';
import type { ApprovalItem, PlanFile } from '../types';

interface DecisionsTabProps {
  plan: PlanFile | null;
  approvals: ApprovalItem[];
}

export const DecisionsTab: React.FC<DecisionsTabProps> = ({ plan, approvals }) => {
  const sortedApprovals = [...approvals].sort((a, b) => {
    const aPend = a.status === 'pending' ? 0 : 1;
    const bPend = b.status === 'pending' ? 0 : 1;
    if (aPend !== bPend) return aPend - bPend;
    const ta = Date.parse(a.decidedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.decidedAt || b.createdAt || '') || 0;
    return tb - ta;
  });

  return (
    <div className="max-w-3xl space-y-4">
      <div className="rounded-lg bg-[#12101d] border border-slate-800 p-4">
        <div className="font-mono font-bold text-xs uppercase text-slate-400 mb-2">
          Plan Decision
        </div>
        {!plan ? (
          <p className="text-xs font-mono text-slate-500">No plan filed for the active project yet.</p>
        ) : (
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-mono font-bold text-white">{plan.title}</span>
              <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-slate-800 border border-slate-700 text-slate-200 uppercase">
                {plan.status}
              </span>
            </div>
            <p className="text-slate-300">{plan.scope}</p>
            {plan.note && <p className="font-mono text-amber-300 text-[11px]">Note: {plan.note}</p>}
            {plan.decidedAt && (
              <div className="font-mono text-[10px] text-slate-500">
                Decided: {new Date(Date.parse(plan.decidedAt)).toLocaleString()}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-lg bg-[#12101d] border border-slate-800 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 font-mono font-bold text-xs text-slate-300">
          Approvals History ({sortedApprovals.length})
        </div>
        <div className="divide-y divide-slate-800/80">
          {sortedApprovals.length === 0 ? (
            <div className="p-6 text-center text-xs font-mono text-slate-500">
              No approval requests recorded.
            </div>
          ) : (
            sortedApprovals.map((ap) => (
              <div key={ap.id} className="px-4 py-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-white">
                    {ap.title} <span className="text-slate-500">({ap.id})</span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase border ${
                      ap.status === 'pending'
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : ap.status === 'approved'
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                          : 'bg-red-500/20 border-red-500/40 text-red-200'
                    }`}
                  >
                    {ap.status}
                  </span>
                </div>
                <p className="text-slate-400">{ap.reason}</p>
                {ap.note && <p className="font-mono text-[11px] text-amber-300">Note: {ap.note}</p>}
                <div className="font-mono text-[10px] text-slate-500">
                  {ap.decidedAt
                    ? `Decided ${new Date(Date.parse(ap.decidedAt)).toLocaleString()}`
                    : `Requested ${new Date(Date.parse(ap.createdAt)).toLocaleString()}`}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
