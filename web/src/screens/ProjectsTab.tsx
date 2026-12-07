import React, { useState } from 'react';
import { FolderGit2, FolderPlus, GitBranch, Plus } from 'lucide-react';
import type { ProjectInfo } from '../types';

interface ProjectsTabProps {
  projects: ProjectInfo[];
  activeProject: string | null;
  projectsRoot?: string;
  claudeRunning: boolean;
  onProjectActivated: (name: string) => void;
}

export const ProjectsTab: React.FC<ProjectsTabProps> = ({
  projects,
  activeProject,
  projectsRoot,
  claudeRunning,
  onProjectActivated,
}) => {
  const [newName, setNewName] = useState('');
  const [attachPath, setAttachPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  const terminalTip = claudeRunning
    ? ''
    : 'Tip: Launch Antigravity or Claude in the embedded terminal below to auto-notify the live session on switch.';

  const loadProject = async (slug: string, name: string) => {
    setError(null);
    const res = await fetch('/api/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to load project');
      return;
    }
    onProjectActivated(name);
  };

  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to create project');
      return;
    }
    setNewName('');
    onProjectActivated(data.project.name);
  };

  const attachExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachPath.trim()) return;
    setError(null);
    const res = await fetch('/api/projects/attach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: attachPath.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to attach folder');
      return;
    }
    setAttachPath('');
    onProjectActivated(data.project.name);
  };

  return (
    <div className="space-y-4 max-w-4xl">
      {error && (
        <div className="p-3 rounded bg-red-500/20 border border-red-500 text-red-200 font-mono text-xs">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <form onSubmit={createProject} className="p-4 rounded-lg bg-[#12101d] border border-slate-800 space-y-2.5">
          <div className="font-mono font-bold text-xs text-white flex items-center gap-1.5">
            <Plus className="w-4 h-4" style={{ color: 'var(--ui-accent)' }} />
            + New project
          </div>
          <p className="text-[11px] text-slate-400">
            Creates a new git repo under <code className="text-slate-200">{projectsRoot || 'the configured projects root'}</code> with a README.md and activates it.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="my-new-app"
              className="flex-1 px-2.5 py-1.5 rounded bg-[#0b0a12] border border-slate-700 font-mono text-xs text-white"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded text-white font-mono text-xs hover:brightness-110 cursor-pointer"
              style={{ backgroundColor: 'var(--ui-accent)' }}
            >
              Create
            </button>
          </div>
          {!claudeRunning && <p className="text-[10px] font-mono text-slate-400">{terminalTip}</p>}
        </form>

        <form onSubmit={attachExisting} className="p-4 rounded-lg bg-[#12101d] border border-slate-800 space-y-2.5">
          <div className="font-mono font-bold text-xs text-white flex items-center gap-1.5">
            <FolderPlus className="w-4 h-4 text-sky-400" />
            + Add existing folder
          </div>
          <p className="text-[11px] text-slate-400">
            Register any local folder path without modifying its contents.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={attachPath}
              onChange={(e) => setAttachPath(e.target.value)}
              placeholder="C:\Users\...\my-repo"
              className="flex-1 px-2.5 py-1.5 rounded bg-[#0b0a12] border border-slate-700 font-mono text-xs text-white"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-mono text-xs"
            >
              Attach
            </button>
          </div>
        </form>
      </div>

      <div className="rounded-lg bg-[#12101d] border border-slate-800 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 font-mono font-bold text-xs text-slate-300">
          Registered Projects ({projects.length})
        </div>
        <div className="divide-y divide-slate-800/80">
          {projects.length === 0 ? (
            <div className="p-6 text-center text-xs font-mono text-slate-500">
              No projects registered yet.
            </div>
          ) : (
            projects.map((p) => {
              const isActive = activeProject === p.slug;
              return (
                <div key={p.slug} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <FolderGit2 className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="font-mono font-bold text-xs text-white">{p.name}</span>
                      {isActive && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                          ACTIVE
                        </span>
                      )}
                      {p.git?.branch && (
                        <span className="text-[11px] font-mono text-slate-400 inline-flex items-center gap-1">
                          <GitBranch className="w-3 h-3" />
                          {p.git.branch}
                          <span className={p.git.dirty ? 'text-amber-300' : 'text-emerald-400'}>
                            ({p.git.dirty ? 'dirty' : 'clean'})
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">{p.path}</div>
                  </div>
                  <button
                    type="button"
                    disabled={isActive}
                    title={isActive ? 'Already active project' : terminalTip || 'Activate project'}
                    onClick={() => loadProject(p.slug, p.name)}
                    className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-mono text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    {isActive ? 'Loaded' : 'Load'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
