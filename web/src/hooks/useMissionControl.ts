import { useCallback, useEffect, useState } from 'react';
import card from '../card.generated.json';
import type { MissionControlState, TelemetryEvent } from '../types';

function emptyBoard(): MissionControlState['board'] {
  const now = new Date().toISOString();
  const agents: MissionControlState['board']['agents'] = {};
  for (const m of card.team) {
    agents[m.name] = {
      state: 'idle',
      task: '',
      say: '',
      since: now,
      heartbeat: now,
      intendedRoom: null,
      voice: '',
    };
  }
  return {
    agents,
    tasks: [],
    plan: null,
    approvals: [],
    mission: { summary: '' },
    usage: null,
  };
}

const INITIAL_STATE: MissionControlState = {
  activeProject: null,
  projectsRoot: undefined,
  registry: { projects: [] },
  board: emptyBoard(),
  telemetryStatus: {
    lastEventTs: null,
    liveSession: false,
  },
};

export function useMissionControl() {
  const [state, setState] = useState<MissionControlState>(INITIAL_STATE);
  const [events, setEvents] = useState<TelemetryEvent[]>([]);
  const [terminalStatus, setTerminalStatus] = useState<{ attached: boolean; claudeRunning: boolean }>({
    attached: false,
    claudeRunning: false,
  });
  const [sseConnected, setSseConnected] = useState(false);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) return;
      const data = await res.json();
      setState({
        activeProject: data.activeProject ?? null,
        projectsRoot: data.projectsRoot,
        registry: data.registry ?? { projects: [] },
        board: data.board ?? emptyBoard(),
        telemetryStatus: data.telemetryStatus ?? { lastEventTs: null, liveSession: false },
      });
    } catch {
      // ignore offline
    }
  }, []);

  const fetchEvents = useCallback(async () => {
    try {
      const res = await fetch('/api/events/recent?limit=120');
      if (!res.ok) return;
      const data = await res.json();
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch {
      // ignore
    }
  }, []);

  const fetchTerminalStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/terminal-status');
      if (!res.ok) return;
      const data = await res.json();
      setTerminalStatus({
        attached: Boolean(data.attached),
        claudeRunning: Boolean(data.claudeRunning),
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchState();
    fetchEvents();
    fetchTerminalStatus();

    const termTimer = window.setInterval(fetchTerminalStatus, 3000);

    const es = new EventSource('/api/stream');
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as { kind: string };
        if (parsed.kind === 'events') {
          fetchEvents();
          fetchState();
        } else if (parsed.kind !== 'connected') {
          fetchState();
        }
      } catch {
        fetchState();
      }
    };

    return () => {
      window.clearInterval(termTimer);
      es.close();
    };
  }, [fetchState, fetchEvents, fetchTerminalStatus]);

  return {
    state,
    events,
    terminalStatus,
    sseConnected,
    refreshState: fetchState,
    refreshEvents: fetchEvents,
    refreshTerminalStatus: fetchTerminalStatus,
  };
}
