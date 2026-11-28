import { useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderKanban,
  Scale,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import card from './card.generated.json';
import { NeedsYouBar } from './components/NeedsYouBar';
import { TerminalDock } from './components/TerminalDock';
import { useMissionControl } from './hooks/useMissionControl';
import { SPRITES } from './officeAssets';
import { BriefTab } from './screens/BriefTab';
import { DecisionsTab } from './screens/DecisionsTab';
import { Office } from './screens/Office';
import { ProjectsTab } from './screens/ProjectsTab';
import { TasksTab } from './screens/TasksTab';
import { TimelineTab } from './screens/TimelineTab';

type TabKey = 'office' | 'projects' | 'tasks' | 'decisions' | 'brief' | 'timeline';

const TABS: Array<{ key: TabKey; label: string; icon: typeof Building2 }> = [
  { key: 'office', label: 'Office', icon: Building2 },
  { key: 'projects', label: 'Projects', icon: FolderKanban },
  { key: 'tasks', label: 'Tasks', icon: CheckSquare },
  { key: 'decisions', label: 'Decisions', icon: Scale },
  { key: 'brief', label: 'Brief', icon: FileText },
  { key: 'timeline', label: 'Timeline', icon: Activity },
];

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('office');
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [lightsSweep, setLightsSweep] = useState(false);
  const [approvedPlanOpen, setApprovedPlanOpen] = useState(false);

  const { state, events, terminalStatus, sseConnected, refreshState, refreshTerminalStatus } =
    useMissionControl();

  useEffect(() => {
    document.title = card.appName;
    document.documentElement.style.setProperty('--ui-accent', card.uiAccent);
  }, []);

  const handleProjectActivated = (name: string) => {
    setLightsSweep(true);
    setToast(`Now working on ${name}`);
    window.setTimeout(() => setLightsSweep(false), 750);
    window.setTimeout(() => setToast(null), 3500);
    refreshState();
  };

  const approvedPlan = state.board.plan?.status === 'approved' ? state.board.plan : null;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0b0a12] text-slate-100 overflow-hidden">
      {/* Needs-You Attention Bar */}
      <NeedsYouBar
        plan={state.board.plan}
        approvals={state.board.approvals}
        tasks={state.board.tasks}
        onRefresh={refreshState}
      />

      {/* Top HUD Bar */}
      <header className="shrink-0 h-12 px-4 bg-[#12101d] border-b border-slate-800/90 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/assets/icon.png"
            alt=""
            className="w-6 h-6 rounded-sm"
            style={{ imageRendering: 'pixelated' }}
          />
          <h1 className="font-mono font-bold text-sm sm:text-base tracking-tight text-white truncate">
            {card.appName}
          </h1>
          <span
            data-testid="hud-active-project"
            className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300"
          >
            {state.activeProject ? `working on ${state.activeProject}` : 'no project loaded'}
          </span>

          {approvedPlan && (
            <button
              type="button"
              onClick={() => setApprovedPlanOpen(true)}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[11px] hover:bg-emerald-500/25"
            >
              <CheckCircle2 className="w-3 h-3" />
              Plan: {approvedPlan.title}
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs font-mono text-slate-400 shrink-0">
          {toast && (
            <span className="px-2.5 py-0.5 rounded bg-violet-600/30 border border-violet-400 text-violet-100">
              {toast}
            </span>
          )}
          <span className={sseConnected ? 'text-emerald-400' : 'text-slate-500'}>
            {sseConnected ? 'SSE LIVE' : 'SSE OFF'}
          </span>
          <span>{card.team.length} agents</span>
        </div>
      </header>

      {/* Main Body */}
      <div className="flex-1 min-h-0 flex">
        {/* Left Sidebar */}
        <aside className="w-44 shrink-0 bg-[#100e1a] border-r border-slate-800/90 p-2 flex flex-col gap-1">
          {TABS.map(({ key, label, icon: Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`tab-${key}`}
                onClick={() => setActiveTab(key)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded text-xs font-mono transition ${
                  active
                    ? 'text-white bg-[#1b172b] border'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60 border border-transparent'
                }`}
                style={active ? { borderColor: 'var(--ui-accent)' } : undefined}
              >
                <Icon className="w-4 h-4 shrink-0" style={active ? { color: 'var(--ui-accent)' } : undefined} />
                <span>{label}</span>
              </button>
            );
          })}
        </aside>

        {/* Main Screen + Collapsible Terminal Dock */}
        <div className="flex-1 min-w-0 flex flex-col">
          <main
            className={`flex-1 min-h-0 overflow-auto p-3 transition-opacity duration-500 ${
              lightsSweep ? 'opacity-25' : 'opacity-100'
            }`}
          >
            {activeTab === 'office' && <Office state={state} events={events} />}
            {activeTab === 'projects' && (
              <ProjectsTab
                projects={state.registry.projects}
                activeProject={state.activeProject}
                claudeRunning={terminalStatus.claudeRunning}
                onProjectActivated={handleProjectActivated}
              />
            )}
            {activeTab === 'tasks' && (
              <TasksTab
                tasks={state.board.tasks}
                activeProject={state.activeProject}
                onRefresh={refreshState}
              />
            )}
            {activeTab === 'decisions' && (
              <DecisionsTab plan={state.board.plan} approvals={state.board.approvals} />
            )}
            {activeTab === 'brief' && (
              <BriefTab
                activeProject={state.activeProject}
                missionSummary={state.board.mission?.summary || ''}
                tasks={state.board.tasks}
                plan={state.board.plan}
              />
            )}
            {activeTab === 'timeline' && <TimelineTab projects={state.registry.projects} />}
          </main>

          <section className="shrink-0 border-t border-slate-800 bg-[#0e0c17]">
            <button
              type="button"
              onClick={() => setTerminalOpen((v) => !v)}
              className="w-full px-4 py-1.5 flex items-center justify-between text-xs font-mono text-slate-300 hover:bg-[#151224]"
            >
              <span className="flex items-center gap-2">
                <TerminalIcon className="w-3.5 h-3.5" style={{ color: 'var(--ui-accent)' }} />
                Embedded Agent Terminal
              </span>
              {terminalOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            </button>
            {terminalOpen && (
              <TerminalDock
                claudeRunning={terminalStatus.claudeRunning}
                onStatusHint={refreshTerminalStatus}
              />
            )}
          </section>
        </div>
      </div>

      {/* Read-only Approved Plan Summary Modal */}
      {approvedPlanOpen && approvedPlan && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#141122] border border-slate-700 rounded-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-[#1a162b]">
              <h3 className="font-mono font-bold text-sm text-emerald-300">
                Approved Plan: {approvedPlan.title}
              </h3>
              <button type="button" onClick={() => setApprovedPlanOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <p className="text-slate-200">{approvedPlan.scope}</p>
              <div className="space-y-1.5">
                {approvedPlan.tasks.map((t) => (
                  <div key={t.id} className="flex items-center gap-2 p-2 rounded bg-[#0c0a14] border border-slate-800">
                    <img
                      src={SPRITES[t.owner]?.portrait}
                      alt={t.owner}
                      className="w-6 h-6 rounded"
                      style={{ imageRendering: 'pixelated' }}
                    />
                    <span className="font-mono text-white">{t.title}</span>
                    <span className="ml-auto font-mono text-slate-400">@{t.owner}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
