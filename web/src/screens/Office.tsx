import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Coffee, Play, Square, X } from 'lucide-react';
import card from '../card.generated.json';
import {
  EDGES,
  NODES,
  OFFICE_MAP,
  ROOM_DOORS,
  ROOM_NODE,
  ROOM_REGIONS,
  ROOM_SEATS,
  SPRITES,
  WORK_HOME,
  type RoomSeat,
} from '../officeAssets';
import type { AgentBoardEntry, MissionControlState, TelemetryEvent } from '../types';

interface OfficeProps {
  state: MissionControlState;
  events: TelemetryEvent[];
}

interface Point {
  x: number;
  y: number;
}

interface CharacterAnim {
  room: string;
  seatId: string;
  x: number;
  y: number;
  facing: 'front' | 'side' | 'back';
  mirrorRight: boolean;
  isMoving: boolean;
  transitionMs: number;
  opacity: number;
  queue: Array<{ x: number; y: number; room: string; seatId: string }>;
}

const ROOM_KEYS = Object.keys(card.rooms);

function buildGraph() {
  const pts = new Map<string, Point>();
  for (const d of ROOM_DOORS) pts.set(d.nodeId, { x: d.x, y: d.y });
  for (const n of NODES) pts.set(n.id, { x: n.x, y: n.y });

  const adj = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push(b);
  };
  for (const [a, b] of EDGES) {
    add(a, b);
    add(b, a);
  }
  return { pts, adj };
}

function bfsNodePath(adj: Map<string, string[]>, startNode: string, endNode: string): string[] {
  if (!startNode || !endNode) return [];
  if (startNode === endNode) return [startNode];
  const queue: string[] = [startNode];
  const prev = new Map<string, string | null>([[startNode, null]]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === endNode) {
      const out: string[] = [];
      let p: string | null = endNode;
      while (p) {
        out.push(p);
        p = prev.get(p) ?? null;
      }
      out.reverse();
      return out;
    }
    for (const nxt of adj.get(cur) || []) {
      if (!prev.has(nxt)) {
        prev.set(nxt, cur);
        queue.push(nxt);
      }
    }
  }
  return [endNode];
}

function formatAgo(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function humanizeEvent(ev: TelemetryEvent): string {
  const who = ev.agent || 'system';
  if (ev.type === 'session_start') return `${who} clocked into the office`;
  if (ev.type === 'session_end') return `${who} signed off for the night`;
  if (ev.type === 'prompt') return `${who} received a new prompt`;
  if (ev.type === 'spawn') return `Dispatched ${who}: ${String(ev.payload?.description || 'subtask')}`;
  if (ev.type === 'done') {
    if (ev.payload?.phantom) return 'Background subagent check finished';
    return `${who} wrapped up${ev.payload?.say ? `: "${String(ev.payload.say).slice(0, 60)}"` : ''}`;
  }
  if (ev.type === 'stage') return `${who} moved to ${String(ev.payload?.room || 'room')}`;
  if (ev.type === 'file_touch') return `${who} updated ${String(ev.payload?.file || 'a file')}`;
  if (ev.type === 'command') return `${who} ran command`;
  if (ev.type === 'idle') return `${who} finished turn`;
  if (ev.type === 'note') return String(ev.payload?.message || 'Board reconciled');
  return `${who}: ${ev.type}`;
}

export const Office: React.FC<OfficeProps> = ({ state, events }) => {
  const graph = useMemo(() => buildGraph(), []);
  const leadName = card.team[0]?.name || 'satoru';
  const [demoOn, setDemoOn] = useState(false);
  const [demoTargets, setDemoTargets] = useState<Record<string, { room: string; say: string }>>({});
  const [hoveredRoom, setHoveredRoom] = useState<string | null>(null);
  const [selectedMember, setSelectedMember] = useState<string | null>(null);
  const [wanderTick, setWanderTick] = useState(0);
  const [holdingFinish, setHoldingFinish] = useState<Record<string, number>>({});
  const prevBoardStatesRef = useRef<Record<string, string>>({});
  const mountedAtRef = useRef(Date.now());
  const legTimersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    return () => {
      for (const tid of Object.values(legTimersRef.current)) {
        clearTimeout(tid);
      }
      legTimersRef.current = {};
    };
  }, []);

  const [anims, setAnims] = useState<Record<string, CharacterAnim>>(() => {
    const init: Record<string, CharacterAnim> = {};
    const breakPool = [...ROOM_SEATS.filter((s) => s.room === 'lounge' || s.room === 'pantry')];
    let bIdx = 0;

    for (const m of card.team) {
      const home = WORK_HOME[m.name];
      const isLead = m.name === leadName;
      const startSeat = isLead ? home : breakPool[bIdx++ % breakPool.length] || home;
      init[m.name] = {
        room: startSeat.room,
        seatId: startSeat.id,
        x: startSeat.x,
        y: startSeat.y,
        facing: 'front',
        mirrorRight: false,
        isMoving: false,
        transitionMs: 0,
        opacity: 1,
        queue: [],
      };
    }
    return init;
  });

  // Gentle break-room wander every 7s when not in demo mode
  useEffect(() => {
    const timer = window.setInterval(() => setWanderTick((t) => t + 1), 7000);
    return () => window.clearInterval(timer);
  }, []);

  // Clearly labelled DEMO toggle: moves agents between random rooms
  useEffect(() => {
    if (!demoOn) {
      setDemoTargets({});
      return;
    }
    const pickRandomTargets = () => {
      const next: Record<string, { room: string; say: string }> = {};
      for (const m of card.team) {
        const room = ROOM_KEYS[Math.floor(Math.random() * ROOM_KEYS.length)];
        next[m.name] = {
          room,
          say: `Demo: walking to ${card.rooms[room as keyof typeof card.rooms]}`,
        };
      }
      setDemoTargets(next);
    };
    pickRandomTargets();
    const timer = window.setInterval(pickRandomTargets, 4200);
    return () => window.clearInterval(timer);
  }, [demoOn]);

  // Track completion transitions for the 2.4s closing bubble rule (skipping completions >5m old on initial load!)
  useEffect(() => {
    const now = Date.now();
    const agents = state.board.agents || {};
    const isInitialLoad = now - mountedAtRef.current < 1500;

    for (const m of card.team) {
      const entry = agents[m.name];
      if (!entry) continue;
      const prev = prevBoardStatesRef.current[m.name];
      prevBoardStatesRef.current[m.name] = entry.state;

      if (entry.state === 'completed' && prev && prev !== 'completed') {
        const sinceMs = Date.parse(entry.since || '') || 0;
        const ageMs = now - sinceMs;
        if (!(isInitialLoad && ageMs > 5 * 60 * 1000)) {
          const until = now + 2400;
          setHoldingFinish((h) => ({ ...h, [m.name]: until }));
          window.setTimeout(() => {
            setHoldingFinish((h) => {
              const copy = { ...h };
              delete copy[m.name];
              return copy;
            });
          }, 2450);
        }
      }
    }
  }, [state.board.agents]);

  // Compute each agent's desired room, badge, bubble, staleness, and non-overlapping seat
  const desired = useMemo(() => {
    const now = Date.now();
    const agents = state.board.agents || {};
    const pendingApprovals = (state.board.approvals || []).filter((a) => a.status === 'pending').length;
    const planAwaiting = state.board.plan?.status === 'awaiting-approval';
    const tasks = state.board.tasks || [];
    const hasProject = Boolean(state.activeProject);

    const assignedSeats = new Set<string>();
    const results: Record<
      string,
      {
        room: string;
        seat: RoomSeat;
        badge: null | { text: string; color: 'amber' | 'red' };
        bubble: string;
        dimmed: boolean;
        staleTag: string | null;
        leavingCompleted: boolean;
      }
    > = {};

    const breakSeats = ROOM_SEATS.filter((s) => s.room === 'lounge' || s.room === 'pantry');

    const pickSeatInRoom = (roomKey: string, memberName: string, isWorking: boolean): RoomSeat => {
      if (isWorking && WORK_HOME[memberName]?.room === roomKey && !assignedSeats.has(WORK_HOME[memberName].id)) {
        assignedSeats.add(WORK_HOME[memberName].id);
        return WORK_HOME[memberName];
      }
      const candidates = ROOM_SEATS.filter((s) => s.room === roomKey && !assignedSeats.has(s.id));
      if (candidates.length > 0) {
        const chosen = candidates[0];
        assignedSeats.add(chosen.id);
        return chosen;
      }
      const fallback = breakSeats.find((s) => !assignedSeats.has(s.id)) || WORK_HOME[memberName] || ROOM_SEATS[0];
      assignedSeats.add(fallback.id);
      return fallback;
    };

    for (let idx = 0; idx < card.team.length; idx += 1) {
      const m = card.team[idx];
      const entry: AgentBoardEntry | undefined = agents[m.name];

      if (demoOn && demoTargets[m.name]) {
        const targetRoom = demoTargets[m.name].room;
        const seat = pickSeatInRoom(targetRoom, m.name, false);
        results[m.name] = {
          room: targetRoom,
          seat,
          badge: null,
          bubble: demoTargets[m.name].say,
          dimmed: false,
          staleTag: null,
          leavingCompleted: false,
        };
        continue;
      }

      if (!hasProject || !entry) {
        const restRoom = m.name === leadName ? m.worksIn : idx % 2 === 0 ? 'lounge' : 'pantry';
        const seat = pickSeatInRoom(restRoom, m.name, m.name === leadName);
        results[m.name] = {
          room: restRoom,
          seat,
          badge: null,
          bubble: '',
          dimmed: false,
          staleTag: null,
          leavingCompleted: false,
        };
        continue;
      }

      const memberTasks = tasks.filter((t) => t.owner === m.name);
      const blockedTask = memberTasks.find((t) => t.status === 'blocked');
      const reviewTask = memberTasks.find((t) => t.status === 'review');
      const activeTask = memberTasks.find((t) => t.status === 'in-progress');
      const planTask = planAwaiting && state.board.plan?.tasks?.some((pt) => pt.owner === m.name);
      const isHolding = Boolean(holdingFinish[m.name] && now < holdingFinish[m.name]);

      let targetRoom = m.name === leadName ? m.worksIn : (idx + wanderTick) % 2 === 0 ? 'lounge' : 'pantry';
      let badge: null | { text: string; color: 'amber' | 'red' } = null;
      let bubble = entry.voice || '';
      let isWorkSeat = m.name === leadName;
      let leavingCompleted = false;

      // Precedence (highest first):
      // 1. Valid 🎬 directive (intendedRoom)
      if (entry.intendedRoom && ROOM_NODE[entry.intendedRoom]) {
        targetRoom = entry.intendedRoom;
        isWorkSeat = targetRoom === m.worksIn;
      }
      // 2. Board state
      else if (m.name === leadName && pendingApprovals > 0) {
        targetRoom = 'approval';
        badge = { text: '!', color: 'amber' };
        bubble = bubble || `${pendingApprovals} approval pending`;
      } else if (planTask) {
        targetRoom = 'briefing';
        bubble = bubble || 'Reviewing mission plan';
      } else if (isHolding) {
        targetRoom = m.worksIn;
        isWorkSeat = true;
        bubble = entry.say || 'Done!';
      } else if (entry.state === 'working' || activeTask) {
        targetRoom = m.worksIn;
        isWorkSeat = true;
        bubble = bubble || entry.task || activeTask?.title || '';
      } else if (reviewTask) {
        targetRoom = 'meeting';
        bubble = bubble || `Review: ${reviewTask.title}`;
      } else if (blockedTask) {
        targetRoom = 'meeting';
        badge = { text: '!', color: 'red' };
        bubble = bubble || `Blocked: ${blockedTask.title}`;
      } else if (entry.state === 'completed') {
        const sinceMs = Date.parse(entry.since || '') || 0;
        const recentCompletion = now - sinceMs <= 5 * 60 * 1000 && now - sinceMs <= 12_000;
        leavingCompleted = recentCompletion;
        targetRoom = m.name === leadName ? m.worksIn : (idx + wanderTick) % 2 === 0 ? 'lounge' : 'pantry';
      }

      // Staleness check: ONLY agents shown as working with heartbeat > 15m old
      let dimmed = false;
      let staleTag: string | null = null;
      if (entry.state === 'working') {
        const hbMs = Date.parse(entry.heartbeat || '') || 0;
        if (hbMs > 0 && now - hbMs > 15 * 60 * 1000) {
          dimmed = true;
          staleTag = formatAgo(entry.heartbeat);
        }
      }

      const seat = pickSeatInRoom(targetRoom, m.name, isWorkSeat);
      results[m.name] = {
        room: targetRoom,
        seat,
        badge,
        bubble,
        dimmed,
        staleTag,
        leavingCompleted,
      };
    }

    return results;
  }, [state.board, state.activeProject, demoOn, demoTargets, wanderTick, holdingFinish, leadName]);

  // Enqueue BFS corridor legs whenever an agent's target seat changes
  useEffect(() => {
    setAnims((prev) => {
      const next = { ...prev };
      let changed = false;

      for (const m of card.team) {
        const cur = prev[m.name];
        const target = desired[m.name];
        if (!cur || !target) continue;

        const lastQueued = cur.queue[cur.queue.length - 1];
        const plannedSeatId = lastQueued ? lastQueued.seatId : cur.seatId;
        if (plannedSeatId === target.seat.id) continue;

        const activeLeg = cur.isMoving ? cur.queue[0] : null;
        const startRoom = activeLeg ? activeLeg.room : cur.room;
        const fromDoor = ROOM_NODE[startRoom];
        const toDoor = ROOM_NODE[target.room];
        const nextLegs: CharacterAnim['queue'] = [];

        if (startRoom === target.room) {
          nextLegs.push({ x: target.seat.x, y: target.seat.y, room: target.room, seatId: target.seat.id });
        } else if (fromDoor && toDoor) {
          const nodeIds = bfsNodePath(graph.adj, fromDoor, toDoor);
          for (const nid of nodeIds) {
            const p = graph.pts.get(nid);
            if (p) nextLegs.push({ x: p.x, y: p.y, room: target.room, seatId: target.seat.id });
          }
          nextLegs.push({ x: target.seat.x, y: target.seat.y, room: target.room, seatId: target.seat.id });
        } else {
          nextLegs.push({ x: target.seat.x, y: target.seat.y, room: target.room, seatId: target.seat.id });
        }

        next[m.name] = {
          ...cur,
          queue: activeLeg ? [activeLeg, ...nextLegs] : nextLegs,
          opacity: target.leavingCompleted ? 0.72 : 1,
        };
        changed = true;
      }

      return changed ? next : prev;
    });
  }, [desired, graph]);

  // Advance BFS walking legs smoothly one leg at a time via CSS transitions (per-agent timers!)
  useEffect(() => {
    for (const [name, anim] of Object.entries(anims)) {
      if (anim.isMoving || anim.queue.length === 0 || legTimersRef.current[name]) {
        continue;
      }
      const leg = anim.queue[0];
      const dx = leg.x - anim.x;
      const dy = leg.y - anim.y;
      const dist = Math.hypot(dx, dy);

      if (dist < 0.25) {
        setAnims((prev) => {
          const cur = prev[name];
          if (!cur || cur.isMoving || cur.queue.length === 0) return prev;
          const remaining = cur.queue.slice(1);
          return {
            ...prev,
            [name]: {
              ...cur,
              x: leg.x,
              y: leg.y,
              room: remaining.length === 0 ? leg.room : cur.room,
              seatId: remaining.length === 0 ? leg.seatId : cur.seatId,
              facing: remaining.length === 0 ? 'front' : cur.facing,
              mirrorRight: remaining.length === 0 ? false : cur.mirrorRight,
              isMoving: false,
              transitionMs: 0,
              opacity: remaining.length === 0 ? 1 : cur.opacity,
              queue: remaining,
            },
          };
        });
        continue;
      }

      const durationMs = Math.round(Math.min(650, Math.max(120, dist * 16)));
      let facing: 'front' | 'side' | 'back' = 'front';
      let mirrorRight = false;
      if (Math.abs(dx) >= Math.abs(dy)) {
        facing = 'side';
        mirrorRight = dx > 0; // source art faces LEFT; mirror when moving RIGHT!
      } else {
        facing = dy < 0 ? 'back' : 'front';
      }

      setAnims((prev) => {
        const cur = prev[name];
        if (!cur || cur.isMoving) return prev;
        return {
          ...prev,
          [name]: {
            ...cur,
            x: leg.x,
            y: leg.y,
            facing,
            mirrorRight,
            isMoving: true,
            transitionMs: durationMs,
          },
        };
      });

      legTimersRef.current[name] = window.setTimeout(() => {
        delete legTimersRef.current[name];
        setAnims((prev) => {
          const cur = prev[name];
          if (!cur) return prev;
          const remaining = cur.queue.slice(1);
          const arrived = remaining.length === 0;
          return {
            ...prev,
            [name]: {
              ...cur,
              room: arrived ? leg.room : cur.room,
              seatId: arrived ? leg.seatId : cur.seatId,
              facing: arrived ? 'front' : cur.facing,
              mirrorRight: arrived ? false : cur.mirrorRight,
              isMoving: false,
              transitionMs: 0,
              opacity: arrived ? 1 : cur.opacity,
              queue: remaining,
            },
          };
        });
      }, durationMs + 15);
    }
  }, [anims]);

  useEffect(() => {
    if (!selectedMember) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedMember(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedMember]);

  const lightsOn = demoOn || state.telemetryStatus.liveSession;
  const selectedProfile = selectedMember ? card.team.find((m) => m.name === selectedMember) : null;
  const selectedEvents = selectedMember
    ? events.filter((e) => e.agent === selectedMember).slice(0, 10)
    : [];

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      {!state.activeProject && (
        <div className="shrink-0 px-3 py-1 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 font-mono text-xs flex items-center justify-between">
          <span>No project loaded — switch to Projects to load or create a workspace.</span>
          <span className="text-[11px] text-amber-300/80">
            {lightsOn ? 'Lights ON' : 'Office dark (waiting for session_start)'}
          </span>
        </div>
      )}

      <div className="flex-1 min-h-0 flex gap-2">
        {/* Left: Compact Team Roster */}
        <aside className="w-48 xl:w-52 shrink-0 bg-[#12101d] border border-slate-800 rounded-lg p-2 flex flex-col gap-1.5 min-h-0 overflow-y-auto">
          <h2 className="font-mono font-bold text-[10px] uppercase tracking-wider text-slate-400 px-1">
            Team Roster ({card.team.length})
          </h2>
          <div className="space-y-1.5">
            {card.team.map((m) => {
              const sprite = SPRITES[m.name];
              const entry = state.board.agents?.[m.name];
              const info = desired[m.name];
              const st = demoOn ? 'working' : entry?.state || 'idle';
              const dotCls =
                st === 'working'
                  ? 'bg-emerald-400'
                  : st === 'blocked'
                    ? 'bg-red-500'
                    : st === 'completed'
                      ? 'bg-sky-400'
                      : 'bg-slate-500';

              return (
                <button
                  key={m.name}
                  type="button"
                  onClick={() => setSelectedMember(m.name)}
                  className="w-full text-left flex items-center gap-2 p-1.5 rounded bg-[#0c0a14] border border-slate-800/90 hover:border-slate-600 transition"
                >
                  <img
                    src={sprite?.portrait}
                    alt={m.name}
                    className="w-9 h-9 rounded border bg-[#161325] shrink-0"
                    style={{ imageRendering: 'pixelated', borderColor: sprite?.colour }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />
                      <span className="font-mono font-bold text-xs text-white truncate">{m.name}</span>
                      <span className="ml-auto text-[10px] font-mono text-slate-400 truncate">{m.role}</span>
                    </div>
                    <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                      {info?.bubble || entry?.task || card.rooms[info?.room as keyof typeof card.rooms] || 'Resting'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Center: Full-Size Office 4:3 Stage + Compact Ticker */}
        <div className="flex-1 min-w-0 flex flex-col gap-1.5 min-h-0">
          <div className="shrink-0 flex items-center justify-between px-2.5 py-1 rounded bg-[#12101d] border border-slate-800 text-xs font-mono">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="text-slate-200 font-semibold truncate">
                {state.activeProject ? `working on ${state.activeProject}` : 'Standby HQ'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 ${
                  lightsOn
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                {lightsOn ? 'LIGHTS ON' : 'LIGHTS OFF'}
              </span>
            </div>

            <button
              type="button"
              data-testid="demo-toggle"
              onClick={() => setDemoOn((v) => !v)}
              className={`px-2.5 py-0.5 rounded text-xs font-mono flex items-center gap-1.5 border transition shrink-0 ${
                demoOn
                  ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
              }`}
            >
              {demoOn ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              {demoOn ? 'Stop demo' : 'DEMO'}
            </button>
          </div>

          {/* Office Map Container (exact 4:3 HD stage filling available space) */}
          <div
            className="flex-1 min-h-0 flex items-center justify-center bg-[#08070d] border border-slate-800 rounded-lg p-1 overflow-hidden"
            style={{ containerType: 'size' }}
          >
            <div
              data-testid="office-stage"
              className="relative isolate z-0 overflow-hidden rounded border border-slate-800"
              style={{
                width: 'min(100cqw, calc(100cqh * 4 / 3))',
                height: 'min(100cqh, calc(100cqw * 3 / 4))',
              }}
            >
              <img
                src={OFFICE_MAP}
                alt={card.appName}
                draggable={false}
                className="w-full h-full object-fill select-none transition-[filter] duration-700"
                style={{
                  imageRendering: 'auto',
                  filter: lightsOn ? 'brightness(1) saturate(1)' : 'brightness(0.28) saturate(0.4)',
                }}
              />

              {/* Subtle Hover Room Labels */}
              {ROOM_REGIONS.map((r) => (
                <div
                  key={r.key}
                  onMouseEnter={() => setHoveredRoom(r.key)}
                  onMouseLeave={() => setHoveredRoom(null)}
                  style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` }}
                  className="absolute z-1"
                >
                  {hoveredRoom === r.key && (
                    <span className="inline-block m-1 px-1.5 py-0.5 rounded bg-black/75 border border-slate-700 text-[10px] font-mono text-slate-200 pointer-events-none">
                      {card.rooms[r.key as keyof typeof card.rooms]}
                    </span>
                  )}
                </div>
              ))}

              {/* Walking & Standing Characters */}
              {card.team.map((m) => {
                const anim = anims[m.name];
                const info = desired[m.name];
                const sprite = SPRITES[m.name];
                if (!anim || !info || !sprite) return null;

                const src =
                  anim.facing === 'side'
                    ? sprite.side
                    : anim.facing === 'back'
                      ? sprite.back
                      : sprite.front;

                const isRest = !info.bubble && !info.badge && !anim.isMoving && info.room !== m.worksIn;

                return (
                  <button
                    key={m.name}
                    type="button"
                    data-testid={`agent-${m.name}`}
                    data-room={anim.room}
                    data-facing={anim.facing}
                    data-mirror={String(anim.mirrorRight)}
                    onClick={() => setSelectedMember(m.name)}
                    style={{
                      left: `${anim.x}%`,
                      top: `${anim.y}%`,
                      zIndex: Math.max(10, Math.round(anim.y * 10)),
                      opacity: info.dimmed ? 0.55 : anim.opacity,
                      transition: anim.transitionMs
                        ? `left ${anim.transitionMs}ms linear, top ${anim.transitionMs}ms linear, opacity 300ms ease`
                        : 'opacity 300ms ease',
                      transform: 'translate(-50%, -100%)',
                    }}
                    className="absolute group focus:outline-none cursor-pointer"
                  >
                    {/* Speech Bubble or Rest Cup */}
                    {(info.bubble || isRest) && (
                      <div
                        style={{ borderColor: sprite.colour }}
                        className="bubble-pop absolute bottom-full left-1/2 mb-1 max-w-[220px] w-max px-2 py-1 rounded bg-[#110e1c]/95 border text-[10px] font-mono text-slate-100 shadow-lg pointer-events-none truncate"
                      >
                        {info.bubble || <Coffee className="w-3 h-3 text-amber-300 inline" />}
                      </div>
                    )}

                    {/* Alert Badge (! amber or red) */}
                    {info.badge && (
                      <span
                        className={`absolute -top-4 right-0 w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center border border-black pointer-events-none ${
                          info.badge.color === 'amber'
                            ? 'bg-amber-400 text-black'
                            : 'bg-red-500 text-white'
                        }`}
                      >
                        {info.badge.text}
                      </span>
                    )}

                    {/* Stale working heartbeat age tag */}
                    {info.staleTag && (
                      <span className="absolute -top-3 left-0 px-1 rounded bg-slate-900/90 border border-slate-700 text-[9px] font-mono text-amber-300 pointer-events-none">
                        {info.staleTag}
                      </span>
                    )}

                    {/* Character Sprite + Soft Drop Shadow */}
                    <div className={anim.isMoving ? '' : 'agent-bob'}>
                      <img
                        src={src}
                        alt={m.name}
                        draggable={false}
                        className="w-auto select-none block"
                        style={{
                          height: 'clamp(56px, 9.5vh, 88px)',
                          imageRendering: 'pixelated',
                          transform: anim.mirrorRight ? 'scaleX(-1)' : undefined,
                          filter: 'drop-shadow(0 4px 3px rgba(0,0,0,0.65))',
                        }}
                      />
                    </div>

                    {/* Name pill below feet */}
                    <span
                      className="absolute top-full left-1/2 -translate-x-1/2 mt-0.5 whitespace-nowrap px-1.5 py-0.2 rounded bg-black/85 border text-[9px] font-mono text-white pointer-events-none"
                      style={{ borderColor: sprite.colour }}
                    >
                      {m.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Team Ticker under map */}
          <div className="shrink-0 px-2.5 py-1 rounded bg-[#12101d] border border-slate-800 text-[11px] font-mono text-slate-300 flex items-center gap-3 overflow-x-auto whitespace-nowrap">
            <span className="text-slate-500 uppercase shrink-0">Ticker:</span>
            {events.length === 0 ? (
              <span className="text-slate-500">Quiet office — waiting for Claude Code events</span>
            ) : (
              events.slice(0, 4).map((ev, i) => (
                <span key={`${ev.ts}-${i}`} className="text-slate-300">
                  • {humanizeEvent(ev)}
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Character Detail Modal */}
      {selectedProfile && (
        <div
          data-testid="character-profile-modal"
          onClick={() => setSelectedMember(null)}
          className="fixed inset-0 z-[1000] bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-[#141122] border border-slate-700 rounded-lg overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-[#1a162b]">
              <div className="flex items-center gap-2">
                <span
                  className="w-3 h-3 rounded-sm"
                  style={{ backgroundColor: SPRITES[selectedProfile.name]?.colour }}
                />
                <h3 className="font-mono font-bold text-sm text-white">
                  {selectedProfile.name} — {selectedProfile.role}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close character profile"
                data-testid="close-character-profile"
                onClick={() => setSelectedMember(null)}
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div className="flex items-center gap-4">
                <img
                  src={SPRITES[selectedProfile.name]?.portraitLarge}
                  alt={selectedProfile.name}
                  className="w-28 h-28 rounded border bg-[#0c0a14]"
                  style={{
                    imageRendering: 'pixelated',
                    borderColor: SPRITES[selectedProfile.name]?.colour,
                  }}
                />
                <div className="space-y-1 text-xs">
                  <div className="text-slate-200 font-medium">{selectedProfile.character}</div>
                  <div className="font-mono text-slate-400">
                    Works in: {card.rooms[selectedProfile.worksIn as keyof typeof card.rooms]}
                  </div>
                  <div className="font-mono text-slate-400">
                    Status: <span className="text-white">{state.board.agents?.[selectedProfile.name]?.state || 'idle'}</span>
                  </div>
                  {state.board.agents?.[selectedProfile.name]?.task && (
                    <div className="text-amber-300 font-mono">
                      Task: {state.board.agents[selectedProfile.name].task}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-around p-3 rounded bg-[#0c0a14] border border-slate-800">
                {(['frontLarge', 'sideLarge', 'backLarge'] as const).map((pose) => (
                  <div key={pose} className="text-center">
                    <img
                      src={SPRITES[selectedProfile.name]?.[pose]}
                      alt={pose}
                      className="w-16 h-16 mx-auto"
                      style={{ imageRendering: 'pixelated' }}
                    />
                    <span className="text-[10px] font-mono text-slate-500">
                      {pose.replace('Large', '')}
                    </span>
                  </div>
                ))}
              </div>

              <div>
                <div className="text-[11px] font-mono uppercase text-slate-400 mb-1.5">
                  Recent Events ({selectedEvents.length})
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1 font-mono text-[11px]">
                  {selectedEvents.length === 0 ? (
                    <p className="text-slate-500">No events recorded yet for {selectedProfile.name}.</p>
                  ) : (
                    selectedEvents.map((ev, i) => (
                      <div key={i} className="p-1.5 rounded bg-[#0c0a14] border border-slate-800/80 text-slate-300 flex justify-between gap-2">
                        <span className="truncate">{humanizeEvent(ev)}</span>
                        <span className="text-slate-500 shrink-0">{formatAgo(ev.ts)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
