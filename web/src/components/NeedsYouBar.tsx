import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, Check, MessageSquare, ShieldAlert, X } from 'lucide-react';
import card from '../card.generated.json';
import { SPRITES } from '../officeAssets';
import type { ApprovalItem, BoardTask, PlanFile } from '../types';

interface NeedsYouBarProps {
  plan: PlanFile | null;
  approvals: ApprovalItem[];
  tasks: BoardTask[];
  onRefresh: () => void;
}

function playAttentionBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.03, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
  } catch {
    // ignore audio block
  }
}

export const NeedsYouBar: React.FC<NeedsYouBarProps> = ({ plan, approvals, tasks, onRefresh }) => {
  const [planOpen, setPlanOpen] = useState(false);
  const [activeApproval, setActiveApproval] = useState<ApprovalItem | null>(null);
  const [note, setNote] = useState('');
  const [conflictErr, setConflictErr] = useState<string | null>(null);
  const [bridgeNotice, setBridgeNotice] = useState<string | null>(null);
  const prevCountRef = useRef(0);

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const planAwaiting = plan?.status === 'awaiting-approval';
  const nowMs = Date.now();
  const alertTasks = tasks.filter((t) => {
    if (t.status === 'blocked') return true;
    if (t.status === 'in-progress' && t.since) {
      return nowMs - Date.parse(t.since) > 20 * 60 * 1000;
    }
    return false;
  });

  const totalCount = (planAwaiting ? 1 : 0) + pendingApprovals.length + alertTasks.length;

  useEffect(() => {
    if (totalCount > prevCountRef.current) {
      playAttentionBeep();
    }
    prevCountRef.current = totalCount;
  }, [totalCount]);

  if (totalCount === 0 && !bridgeNotice) return null;

  const submitPlanDecision = async (decision: 'approved' | 'changes-requested' | 'rejected') => {
    setConflictErr(null);
    const res = await fetch('/api/plan/decision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, note }),
    });
    const data = await res.json();
    if (res.status === 409) {
      const details = (data.conflicts || [])
        .map((c: { file: string; tasks: [string, string] }) => `${c.file} (${c.tasks.join(' vs ')})`)
        .join(', ');
      setConflictErr(`Conflict guard: overlapping file claim(s): ${details}`);
      return;
    }
    if (!res.ok) {
      setConflictErr(data.error || 'Failed to submit plan decision');
      return;
    }
    setPlanOpen(false);
    setNote('');
    if (data.terminalBridge && !data.terminalBridge.injected) {
      const lead = card.team[0]?.name || 'lead';
      setBridgeNotice(`no live terminal — tell ${lead} yourself`);
      setTimeout(() => setBridgeNotice(null), 4000);
    }
    onRefresh();
  };

  const submitApprovalDecision = async (
    id: string,
    decision: 'approved' | 'rejected' | 'discuss'
  ) => {
    const res = await fetch(`/api/approvals/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, note }),
    });
    const data = await res.json();
    setActiveApproval(null);
    setNote('');
    if (data.terminalBridge && !data.terminalBridge.injected) {
      const lead = card.team[0]?.name || 'lead';
      setBridgeNotice(`no live terminal — tell ${lead} yourself`);
      setTimeout(() => setBridgeNotice(null), 4000);
    }
    onRefresh();
  };

  return (
    <>
      {totalCount > 0 ? (
        <div
          data-testid="needs-you-bar"
          className="shrink-0 px-4 py-2 bg-amber-500/15 border-b border-amber-400/50 flex flex-wrap items-center gap-2 text-xs font-mono animate-pulse"
        >
          <span className="flex items-center gap-1.5 font-bold text-amber-200">
            <Bell className="w-3.5 h-3.5 text-amber-300" />
            NEEDS YOU ({totalCount}):
          </span>

          {planAwaiting && plan && (
            <button
              type="button"
              onClick={() => {
                setConflictErr(null);
                setPlanOpen(true);
              }}
              className="px-2.5 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white"
            >
              Review Plan: {plan.title}
            </button>
          )}

          {pendingApprovals.map((ap) => (
            <button
              key={ap.id}
              type="button"
              onClick={() => setActiveApproval(ap)}
              className="px-2.5 py-1 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400 text-amber-100"
            >
              [{ap.risk}] {ap.title}
            </button>
          ))}

          {alertTasks.map((t) => (
            <span
              key={t.id}
              className="px-2 py-1 rounded bg-red-500/20 border border-red-500/50 text-red-200 inline-flex items-center gap-1"
            >
              <AlertTriangle className="w-3 h-3" />
              {t.status === 'blocked' ? 'Blocked' : 'Stalled'}: {t.title} ({t.owner})
            </span>
          ))}

          {bridgeNotice && <span className="ml-auto text-slate-300 text-[11px]">{bridgeNotice}</span>}
        </div>
      ) : (
        bridgeNotice && (
          <div className="shrink-0 px-4 py-1.5 bg-slate-900 border-b border-slate-800 text-[11px] font-mono text-slate-300">
            {bridgeNotice}
          </div>
        )
      )}

      {/* Plan Approval Modal */}
      {planOpen && plan && (
        <div
          onClick={() => setPlanOpen(false)}
          className="fixed inset-0 z-[1000] bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-[#141122] border border-slate-700 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-[#1a162b]">
              <h3 className="font-mono font-bold text-sm text-white">Plan Approval: {plan.title}</h3>
              <button
                type="button"
                aria-label="Close plan approval"
                onClick={() => setPlanOpen(false)}
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto space-y-4 text-xs">
              <div>
                <div className="font-mono text-[11px] uppercase text-slate-400 mb-1">Scope</div>
                <p className="text-slate-200 leading-relaxed">{plan.scope}</p>
              </div>

              <div>
                <div className="font-mono text-[11px] uppercase text-slate-400 mb-1.5">
                  Tasks ({plan.tasks.length})
                </div>
                <div className="space-y-1.5">
                  {plan.tasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-start gap-2.5 p-2 rounded bg-[#0c0a14] border border-slate-800"
                    >
                      <img
                        src={SPRITES[t.owner]?.portrait}
                        alt={t.owner}
                        className="w-8 h-8 rounded border bg-[#161325]"
                        style={{ imageRendering: 'pixelated', borderColor: SPRITES[t.owner]?.colour }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-white font-semibold">
                          {t.title} <span className="text-slate-400">(@{t.owner})</span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-400 truncate">
                          Files: {(t.files || []).join(', ') || 'none'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {plan.risks?.length > 0 && (
                <div>
                  <div className="font-mono text-[11px] uppercase text-slate-400 mb-1">Risks</div>
                  <ul className="list-disc pl-5 text-amber-200 space-y-0.5">
                    {plan.risks.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {conflictErr && (
                <div className="p-2.5 rounded bg-red-500/20 border border-red-500 text-red-200 font-mono flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>{conflictErr}</span>
                </div>
              )}

              <div>
                <label className="block font-mono text-[11px] text-slate-400 mb-1">Note (optional)</label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional guidance for changes or rejection..."
                  className="w-full px-2.5 py-1.5 rounded bg-[#0c0a14] border border-slate-700 font-mono text-xs text-white"
                />
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-800 bg-[#110e1c] flex flex-wrap justify-end gap-2 font-mono text-xs">
              <button
                type="button"
                onClick={() => submitPlanDecision('rejected')}
                className="px-3 py-1.5 rounded bg-red-600/80 hover:bg-red-500 text-white"
              >
                Reject
              </button>
              <button
                type="button"
                onClick={() => submitPlanDecision('changes-requested')}
                className="px-3 py-1.5 rounded bg-amber-600/80 hover:bg-amber-500 text-white"
              >
                Request changes
              </button>
              <button
                type="button"
                disabled={Boolean(conflictErr)}
                onClick={() => submitPlanDecision('approved')}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold"
              >
                Approve &amp; start
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Individual Approval Modal */}
      {activeApproval && (
        <div
          onClick={() => setActiveApproval(null)}
          className="fixed inset-0 z-[1000] bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#141122] border border-slate-700 rounded-lg overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-[#1a162b]">
              <h3 className="font-mono font-bold text-sm text-white">{activeApproval.title}</h3>
              <button
                type="button"
                aria-label="Close approval request"
                onClick={() => setActiveApproval(null)}
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="font-mono text-amber-300">Risk: {activeApproval.risk}</div>
              <p className="text-slate-200">{activeApproval.reason}</p>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note..."
                className="w-full px-2.5 py-1.5 rounded bg-[#0c0a14] border border-slate-700 font-mono text-xs text-white"
              />
            </div>
            <div className="px-4 py-3 border-t border-slate-800 bg-[#110e1c] flex justify-end gap-2 font-mono text-xs">
              <button
                type="button"
                onClick={() => submitApprovalDecision(activeApproval.id, 'rejected')}
                className="px-3 py-1.5 rounded bg-red-600/80 hover:bg-red-500 text-white"
              >
                Reject
              </button>
              <button
                type="button"
                onClick={() => submitApprovalDecision(activeApproval.id, 'discuss')}
                className="px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-600 text-white inline-flex items-center gap-1"
              >
                <MessageSquare className="w-3 h-3" /> Discuss
              </button>
              <button
                type="button"
                onClick={() => submitApprovalDecision(activeApproval.id, 'approved')}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1"
              >
                <Check className="w-3 h-3" /> Approve
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
