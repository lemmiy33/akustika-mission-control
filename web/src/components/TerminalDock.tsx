import React, { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Play, Sparkles } from 'lucide-react';
import card from '../card.generated.json';

interface TerminalDockProps {
  claudeRunning: boolean;
  onStatusHint?: () => void;
}

const SID_KEY = 'akustika_terminal_sid';

function getOrCreateSid(): string {
  const existing = localStorage.getItem(SID_KEY);
  if (existing) return existing;
  const created = `pty-${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(SID_KEY, created);
  return created;
}

export const TerminalDock: React.FC<TerminalDockProps> = ({ claudeRunning, onStatusHint }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [wsState, setWsState] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const safeFit = () => {
      if (!el || el.clientWidth < 16 || el.clientHeight < 16) return;
      try {
        fitAddon.fit();
      } catch {
        // xterm core render service not yet ready
      }
    };

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      theme: {
        background: '#09080f',
        foreground: '#e2e8f0',
        cursor: card.uiAccent,
        selectionBackground: '#8b5cf644',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    requestAnimationFrame(() => safeFit());
    termRef.current = term;

    const sid = getOrCreateSid();
    let disposed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      setWsState('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/pty`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsState('open');
        safeFit();
        ws.send(JSON.stringify({ type: 'init', sid, cols: term.cols, rows: term.rows }));
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            data?: string;
            scrollback?: string;
            reattached?: boolean;
          };
          if (msg.type === 'ready') {
            if (msg.reattached && msg.scrollback) {
              term.reset();
              term.write(msg.scrollback);
            }
          } else if (msg.type === 'output' && msg.data) {
            term.write(msg.data);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        setWsState('closed');
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    connect();

    const dataSub = term.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeObs = new ResizeObserver(() => {
      safeFit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    resizeObs.observe(el);

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      resizeObs.disconnect();
      dataSub.dispose();
      wsRef.current?.close();
      term.dispose();
    };
  }, []);

  const launchAgentCli = (cmd: 'agy' | 'claude') => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: `${cmd}\r` }));
      setTimeout(() => onStatusHint?.(), 800);
      setTimeout(() => onStatusHint?.(), 2600);
    } else {
      setNotice('Terminal connecting — try again in a moment');
      setTimeout(() => setNotice(null), 2500);
    }
  };

  const wakeLead = async () => {
    const lead = card.team[0]?.name || 'lead';
    try {
      const res = await fetch('/api/terminal/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `Hey ${lead}, check the active project and summarize what we should tackle next.`,
        }),
      }).then((r) => r.json());

      if (!res.injected) {
        setNotice(res.reason || `No live agent CLI — tell ${lead} yourself`);
        setTimeout(() => setNotice(null), 3500);
      }
    } catch {
      setNotice(`Daemon unreachable — could not wake ${lead}`);
      setTimeout(() => setNotice(null), 3500);
    }
  };

  const leadName = card.team[0]?.name || 'lead';

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#09080f] overflow-hidden">
      <div className="shrink-0 relative z-10 px-2.5 py-1.5 bg-[#12101d] border-b border-slate-800/80 flex flex-col gap-1.5 text-xs font-mono">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              wsState === 'open' ? 'bg-emerald-400' : 'bg-amber-400'
            }`}
          />
          <span className="text-slate-300 truncate text-[11px]">
            {claudeRunning ? 'TERMINAL · Agent CLI active' : 'TERMINAL · Shell ready'}
          </span>
          {notice && <span className="text-amber-300 text-[10px] truncate">· {notice}</span>}
        </div>
        <div className="flex items-center flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="launch-agy"
            onClick={() => launchAgentCli('agy')}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-[11px] flex items-center gap-1"
          >
            <Play className="w-3 h-3" style={{ color: 'var(--ui-accent)' }} />
            Antigravity
          </button>
          <button
            type="button"
            data-testid="launch-claude"
            onClick={() => launchAgentCli('claude')}
            className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-slate-200 text-[11px] flex items-center gap-1"
            title="Launch Claude Code CLI if installed"
          >
            Claude
          </button>
          <button
            type="button"
            onClick={wakeLead}
            className="ml-auto px-2 py-1 rounded text-white text-[11px] flex items-center gap-1"
            style={{ backgroundColor: 'var(--ui-accent)' }}
          >
            <Sparkles className="w-3 h-3" />
            Wake {leadName}
          </button>
        </div>
      </div>
      <div ref={containerRef} data-testid="xterm-container" className="flex-1 min-h-0 overflow-hidden px-2 py-1" />
    </div>
  );
};
