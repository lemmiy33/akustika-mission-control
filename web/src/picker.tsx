import React, { StrictMode, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import card from './card.generated.json';
import { OFFICE_MAP } from './officeAssets';
import './index.css';

type Mode = 'ROOM' | 'SEAT' | 'DOOR' | 'NODE' | 'CONNECT';

interface RoomRegion {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RoomSeat {
  id: string;
  room: string;
  x: number;
  y: number;
}

interface RoomDoor {
  room: string;
  nodeId: string;
  x: number;
  y: number;
}

interface CorridorNode {
  id: string;
  x: number;
  y: number;
}

interface OfficeCoordinates {
  rooms: RoomRegion[];
  seats: RoomSeat[];
  doors: RoomDoor[];
  nodes: CorridorNode[];
  edges: Array<[string, string]>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

const ROOM_KEYS = Object.keys(card.rooms) as Array<keyof typeof card.rooms>;

function computeReachable(coords: OfficeCoordinates): Set<string> {
  const adj = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push(b);
  };
  for (const [a, b] of coords.edges) {
    add(a, b);
    add(b, a);
  }
  const startNode = coords.doors[0]?.nodeId || coords.nodes[0]?.id;
  if (!startNode) return new Set();

  const seen = new Set<string>([startNode]);
  const q = [startNode];
  while (q.length > 0) {
    const cur = q.shift()!;
    for (const nxt of adj.get(cur) || []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        q.push(nxt);
      }
    }
  }
  const reachableRooms = new Set<string>();
  for (const d of coords.doors) {
    if (seen.has(d.nodeId)) reachableRooms.add(d.room);
  }
  return reachableRooms;
}

function PickerApp() {
  const [coords, setCoords] = useState<OfficeCoordinates>({
    rooms: [],
    seats: [],
    doors: [],
    nodes: [],
    edges: [],
  });
  const [, setHistory] = useState<OfficeCoordinates[]>([]);
  const [mode, setMode] = useState<Mode>('ROOM');
  const [selectedRoomKey, setSelectedRoomKey] = useState<string>(ROOM_KEYS[0] || 'briefing');
  const [nodeNameInput, setNodeNameInput] = useState<string>('j_top');
  const [connectStart, setConnectStart] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [jsonBox, setJsonBox] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string>('Ready');

  const containerRef = useRef<HTMLDivElement | null>(null);

  const commit = (updater: (prev: OfficeCoordinates) => OfficeCoordinates) => {
    setCoords((prev) => {
      setHistory((h) => [...h.slice(-30), prev]);
      return updater(prev);
    });
  };

  const handleUndo = () => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setCoords(prev);
      return h.slice(0, -1);
    });
  };

  const toPct = (clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
    return { x: round1(x), y: round1(y) };
  };

  const allGraphPoints = useMemo(() => {
    const pts: Array<{ id: string; label: string; x: number; y: number; kind: 'door' | 'node' }> = [];
    for (const d of coords.doors) {
      pts.push({ id: d.nodeId, label: `door:${d.room}`, x: d.x, y: d.y, kind: 'door' });
    }
    for (const n of coords.nodes) {
      pts.push({ id: n.id, label: n.id, x: n.x, y: n.y, kind: 'node' });
    }
    return pts;
  }, [coords.doors, coords.nodes]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = toPct(e.clientX, e.clientY);

    if (mode === 'ROOM') {
      setDragStart(pt);
      setDragCurrent(pt);
      return;
    }

    if (mode === 'SEAT') {
      const containerRoom = coords.rooms.find(
        (r) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h
      );
      if (!containerRoom) {
        setStatusMsg('Click inside a placed ROOM rectangle to assign a seat.');
        return;
      }
      const seatCount = coords.seats.filter((s) => s.room === containerRoom.key).length + 1;
      const newSeat: RoomSeat = {
        id: `${containerRoom.key}_seat_${seatCount}`,
        room: containerRoom.key,
        x: pt.x,
        y: pt.y,
      };
      commit((prev) => ({ ...prev, seats: [...prev.seats, newSeat] }));
      setStatusMsg(`Placed seat ${newSeat.id} in ${containerRoom.key}`);
      return;
    }

    if (mode === 'DOOR') {
      const nodeId = `door_${selectedRoomKey}`;
      commit((prev) => ({
        ...prev,
        doors: [...prev.doors.filter((d) => d.room !== selectedRoomKey), { room: selectedRoomKey, nodeId, x: pt.x, y: pt.y }],
      }));
      setStatusMsg(`Placed door for ${selectedRoomKey} (${nodeId})`);
      return;
    }

    if (mode === 'NODE') {
      const cleanId = nodeNameInput.trim() || `j_${coords.nodes.length + 1}`;
      commit((prev) => ({
        ...prev,
        nodes: [...prev.nodes.filter((n) => n.id !== cleanId), { id: cleanId, x: pt.x, y: pt.y }],
      }));
      setStatusMsg(`Placed node ${cleanId}`);
      return;
    }

    if (mode === 'CONNECT') {
      let nearest: (typeof allGraphPoints)[number] | null = null;
      let best = 4.0;
      for (const gp of allGraphPoints) {
        const d = Math.hypot(gp.x - pt.x, gp.y - pt.y);
        if (d < best) {
          best = d;
          nearest = gp;
        }
      }
      if (!nearest) {
        setStatusMsg('Click closer to a door or corridor node to connect.');
        return;
      }
      if (!connectStart) {
        setConnectStart(nearest.id);
        setStatusMsg(`Connect from ${nearest.id} -> click destination node/door`);
      } else if (connectStart !== nearest.id) {
        const a = connectStart;
        const b = nearest.id;
        commit((prev) => {
          const exists = prev.edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
          if (exists) return prev;
          return { ...prev, edges: [...prev.edges, [a, b]] };
        });
        setConnectStart(null);
        setStatusMsg(`Connected ${a} <-> ${b}`);
      } else {
        setConnectStart(null);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'ROOM' && dragStart) {
      setDragCurrent(toPct(e.clientX, e.clientY));
    }
  };

  const handlePointerUp = () => {
    if (mode === 'ROOM' && dragStart && dragCurrent) {
      const x = round1(Math.min(dragStart.x, dragCurrent.x));
      const y = round1(Math.min(dragStart.y, dragCurrent.y));
      const w = round1(Math.abs(dragCurrent.x - dragStart.x));
      const h = round1(Math.abs(dragCurrent.y - dragStart.y));
      if (w >= 2 && h >= 2) {
        commit((prev) => ({
          ...prev,
          rooms: [...prev.rooms.filter((r) => r.key !== selectedRoomKey), { key: selectedRoomKey, x, y, w, h }],
        }));
        setStatusMsg(`Placed room "${selectedRoomKey}" (${x}%, ${y}%, ${w}%x${h}%)`);
      }
      setDragStart(null);
      setDragCurrent(null);
    }
  };

  // Live Checklist driven by card.generated.json
  const checklist = useMemo(() => {
    const placedRooms = new Set(coords.rooms.map((r) => r.key));
    const doorRooms = new Set(coords.doors.map((d) => d.room));
    const reachableRooms = computeReachable(coords);

    const neededSeats: Record<string, number> = { command: 0, workspace: 0, server: 0 };
    for (const m of card.team) {
      neededSeats[m.worksIn] = (neededSeats[m.worksIn] || 0) + 1;
    }

    const seatCounts: Record<string, number> = {};
    for (const s of coords.seats) {
      seatCounts[s.room] = (seatCounts[s.room] || 0) + 1;
    }

    const items = [
      {
        label: `All 8 room rectangles placed (${placedRooms.size}/8)`,
        ok: ROOM_KEYS.every((k) => placedRooms.has(k)),
      },
      {
        label: `Every room has a door (${doorRooms.size}/8)`,
        ok: ROOM_KEYS.every((k) => doorRooms.has(k)),
      },
      ...(['command', 'workspace', 'server'] as const).map((rk) => ({
        label: `${card.rooms[rk]} seats: ${seatCounts[rk] || 0}/${neededSeats[rk]}`,
        ok: (seatCounts[rk] || 0) >= neededSeats[rk],
      })),
      {
        label: `All 8 rooms reachable via edges (${reachableRooms.size}/8)`,
        ok: ROOM_KEYS.every((k) => reachableRooms.has(k)),
      },
    ];
    return items;
  }, [coords]);

  const allSatisfied = checklist.every((c) => c.ok);

  const handleExport = () => {
    const text = JSON.stringify(coords, null, 2);
    setJsonBox(text);
  };

  const handleImport = () => {
    try {
      const parsed = JSON.parse(jsonBox) as OfficeCoordinates;
      if (!Array.isArray(parsed.rooms) || !Array.isArray(parsed.seats)) {
        throw new Error('Invalid office-coordinates JSON shape');
      }
      commit(() => parsed);
      setStatusMsg('Imported coordinates JSON');
    } catch (err) {
      setStatusMsg(`Import failed: ${(err as Error).message}`);
    }
  };

  const pointLookup = new Map(allGraphPoints.map((p) => [p.id, p]));

  return (
    <div className="min-h-screen bg-[#0b0a12] text-slate-100 p-4 flex flex-col lg:flex-row gap-4">
      {/* Left Interactive Map Canvas */}
      <div className="flex-1 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#12101d] border border-slate-800 rounded px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ROOM', 'SEAT', 'DOOR', 'NODE', 'CONNECT'] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                data-testid={`mode-${m}`}
                onClick={() => {
                  setMode(m);
                  setConnectStart(null);
                }}
                className={`px-2.5 py-1 rounded text-xs font-mono border ${
                  mode === m
                    ? 'bg-violet-600 border-violet-400 text-white'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {(mode === 'ROOM' || mode === 'DOOR') && (
              <select
                data-testid="room-select"
                value={selectedRoomKey}
                onChange={(e) => setSelectedRoomKey(e.target.value)}
                className="px-2 py-1 rounded bg-[#0b0a12] border border-slate-700 text-xs font-mono"
              >
                {ROOM_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {k} — {card.rooms[k]}
                  </option>
                ))}
              </select>
            )}
            {mode === 'NODE' && (
              <input
                type="text"
                value={nodeNameInput}
                onChange={(e) => setNodeNameInput(e.target.value)}
                placeholder="j_top"
                className="w-28 px-2 py-1 rounded bg-[#0b0a12] border border-slate-700 text-xs font-mono"
              />
            )}
            <button
              type="button"
              onClick={handleUndo}
              className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-xs font-mono hover:bg-slate-700"
            >
              Undo
            </button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center bg-[#09080f] border border-slate-800 rounded p-2">
          <div
            ref={containerRef}
            data-testid="picker-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className="relative w-full max-w-[1000px] aspect-[4/3] select-none cursor-crosshair border border-slate-700 overflow-hidden"
          >
            <img
              src={OFFICE_MAP}
              alt="Office Map"
              draggable={false}
              className="w-full h-full object-fill pointer-events-none"
              style={{ imageRendering: 'pixelated' }}
            />

            {/* Edges */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
              {coords.edges.map(([a, b]) => {
                const pa = pointLookup.get(a);
                const pb = pointLookup.get(b);
                if (!pa || !pb) return null;
                return (
                  <line
                    key={`${a}-${b}`}
                    x1={pa.x}
                    y1={pa.y}
                    x2={pb.x}
                    y2={pb.y}
                    stroke="#38bdf8"
                    strokeWidth="0.45"
                    strokeDasharray="1 0.6"
                  />
                );
              })}
            </svg>

            {/* Placed Rooms */}
            {coords.rooms.map((r) => (
              <div
                key={r.key}
                style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` }}
                className="absolute border-2 border-violet-400/80 bg-violet-500/15 pointer-events-none"
              >
                <span className="inline-block bg-black/80 text-violet-200 text-[10px] font-mono px-1">
                  {r.key} ({card.rooms[r.key as keyof typeof card.rooms]})
                </span>
              </div>
            ))}

            {/* Active Drag Room Preview */}
            {dragStart && dragCurrent && (
              <div
                style={{
                  left: `${Math.min(dragStart.x, dragCurrent.x)}%`,
                  top: `${Math.min(dragStart.y, dragCurrent.y)}%`,
                  width: `${Math.abs(dragCurrent.x - dragStart.x)}%`,
                  height: `${Math.abs(dragCurrent.y - dragStart.y)}%`,
                }}
                className="absolute border-2 border-dashed border-amber-300 bg-amber-400/20 pointer-events-none"
              />
            )}

            {/* Seats */}
            {coords.seats.map((s) => (
              <div
                key={s.id}
                style={{ left: `${s.x}%`, top: `${s.y}%`, transform: 'translate(-50%, -50%)' }}
                className="absolute px-1 py-0.5 rounded bg-emerald-500/90 text-black text-[9px] font-mono font-bold pointer-events-none"
              >
                {s.id}
              </div>
            ))}

            {/* Doors */}
            {coords.doors.map((d) => (
              <div
                key={d.nodeId}
                style={{ left: `${d.x}%`, top: `${d.y}%`, transform: 'translate(-50%, -50%)' }}
                className={`absolute px-1 py-0.5 rounded text-[9px] font-mono font-bold pointer-events-none ${
                  connectStart === d.nodeId ? 'bg-amber-300 text-black' : 'bg-red-500 text-white'
                }`}
              >
                {d.nodeId}
              </div>
            ))}

            {/* Corridor Nodes */}
            {coords.nodes.map((n) => (
              <div
                key={n.id}
                style={{ left: `${n.x}%`, top: `${n.y}%`, transform: 'translate(-50%, -50%)' }}
                className={`absolute px-1 py-0.5 rounded text-[9px] font-mono font-bold pointer-events-none ${
                  connectStart === n.id ? 'bg-amber-300 text-black' : 'bg-sky-500 text-black'
                }`}
              >
                {n.id}
              </div>
            ))}
          </div>
        </div>
        <div className="text-xs font-mono text-slate-400">{statusMsg}</div>
      </div>

      {/* Right Checklist & Export Panel */}
      <aside className="w-full lg:w-88 bg-[#12101d] border border-slate-800 rounded p-3 flex flex-col gap-3">
        <div>
          <h2 className="font-mono font-bold text-sm text-white">Picker Checklist</h2>
          <div
            className={`mt-2 space-y-1.5 p-2.5 rounded border text-xs font-mono ${
              allSatisfied ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-red-500/60 bg-red-500/10'
            }`}
          >
            {checklist.map((item) => (
              <div key={item.label} className={item.ok ? 'text-emerald-300' : 'text-red-300'}>
                {item.ok ? '✓' : '✗'} {item.label}
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="export-btn"
            onClick={handleExport}
            className="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-xs font-mono text-white"
          >
            Export JSON
          </button>
          <button
            type="button"
            onClick={handleImport}
            className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-mono text-slate-200"
          >
            Import JSON
          </button>
          <button
            type="button"
            onClick={() => {
              commit(() => ({ rooms: [], seats: [], doors: [], nodes: [], edges: [] }));
              setJsonBox('');
            }}
            className="px-3 py-1.5 rounded bg-red-900/50 hover:bg-red-800/60 border border-red-700 text-xs font-mono text-red-200 ml-auto"
          >
            Clear All
          </button>
        </div>

        <textarea
          data-testid="coords-json"
          value={jsonBox}
          onChange={(e) => setJsonBox(e.target.value)}
          rows={14}
          placeholder="Exported office-coordinates.json appears here..."
          className="w-full p-2 rounded bg-[#09080f] border border-slate-800 font-mono text-[11px] text-slate-200"
        />

        {/* Quick delete lists */}
        <div className="text-[11px] font-mono text-slate-400 space-y-1 max-h-40 overflow-y-auto">
          {coords.rooms.map((r) => (
            <div key={r.key} className="flex justify-between">
              <span>room:{r.key}</span>
              <button
                type="button"
                onClick={() => commit((p) => ({ ...p, rooms: p.rooms.filter((x) => x.key !== r.key) }))}
                className="text-red-400 hover:text-red-300"
              >
                delete
              </button>
            </div>
          ))}
          {coords.seats.map((s) => (
            <div key={s.id} className="flex justify-between">
              <span>seat:{s.id}</span>
              <button
                type="button"
                onClick={() => commit((p) => ({ ...p, seats: p.seats.filter((x) => x.id !== s.id) }))}
                className="text-red-400 hover:text-red-300"
              >
                delete
              </button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PickerApp />
  </StrictMode>
);
