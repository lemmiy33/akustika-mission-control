import { exec } from 'node:child_process';
import type http from 'node:http';
import * as pty from 'node-pty';
import { WebSocketServer, type WebSocket } from 'ws';

interface PtySession {
  sid: string;
  proc: pty.IPty;
  scrollback: string;
  clients: Set<WebSocket>;
  lastUsedAt: number;
  claudeRunning: boolean;
}

const MAX_SCROLLBACK = 200 * 1024; // ~200 KB

export class TerminalManager {
  private sessions = new Map<string, PtySession>();
  private repoRoot: string;
  private wss: WebSocketServer;

  constructor(server: http.Server, repoRoot: string) {
    this.repoRoot = repoRoot;
    this.wss = new WebSocketServer({ server, path: '/pty' });
    this.wss.on('connection', (ws) => this.handleSocket(ws));
  }

  private getOrCreateSession(sid: string, cols = 100, rows = 24): { session: PtySession; reattached: boolean } {
    const existing = this.sessions.get(sid);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return { session: existing, reattached: true };
    }

    const shell = process.platform === 'win32'
      ? 'powershell.exe'
      : process.env.SHELL || 'bash';

    const proc = pty.spawn(shell, [], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: this.repoRoot,
      env: process.env as Record<string, string>,
    });

    const session: PtySession = {
      sid,
      proc,
      scrollback: '',
      clients: new Set(),
      lastUsedAt: Date.now(),
      claudeRunning: false,
    };

    proc.onData((data) => {
      session.scrollback += data;
      if (session.scrollback.length > MAX_SCROLLBACK) {
        session.scrollback = session.scrollback.slice(-MAX_SCROLLBACK);
      }
      session.lastUsedAt = Date.now();
      const payload = JSON.stringify({ type: 'output', data });
      for (const client of session.clients) {
        if (client.readyState === 1) client.send(payload);
      }
    });

    proc.onExit(() => {
      this.sessions.delete(sid);
      const payload = JSON.stringify({ type: 'exit' });
      for (const client of session.clients) {
        if (client.readyState === 1) client.send(payload);
      }
    });

    this.sessions.set(sid, session);
    return { session, reattached: false };
  }

  private handleSocket(ws: WebSocket) {
    let boundSession: PtySession | null = null;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type: string;
          sid?: string;
          cols?: number;
          rows?: number;
          data?: string;
        };

        if (msg.type === 'init' && msg.sid) {
          const { session, reattached } = this.getOrCreateSession(
            msg.sid,
            msg.cols || 100,
            msg.rows || 24
          );
          boundSession = session;
          session.clients.add(ws);
          ws.send(
            JSON.stringify({
              type: 'ready',
              sid: session.sid,
              reattached,
              scrollback: session.scrollback,
            })
          );
          return;
        }

        if (!boundSession) return;

        if (msg.type === 'input' && typeof msg.data === 'string') {
          boundSession.lastUsedAt = Date.now();
          boundSession.proc.write(msg.data);
          return;
        }

        if (msg.type === 'resize' && msg.cols && msg.rows) {
          boundSession.proc.resize(Math.max(10, msg.cols), Math.max(4, msg.rows));
          return;
        }

        if (msg.type === 'kill') {
          const sid = boundSession.sid;
          boundSession.proc.kill();
          this.sessions.delete(sid);
        }
      } catch {
        // Ignore malformed WS payloads
      }
    });

    ws.on('close', () => {
      if (boundSession) {
        boundSession.clients.delete(ws);
      }
      // Do NOT kill PTY on disconnect — browser reload must re-attach!
    });
  }

  private getMostRecentSession(): PtySession | null {
    let best: PtySession | null = null;
    for (const s of this.sessions.values()) {
      if (!best || s.lastUsedAt > best.lastUsedAt) best = s;
    }
    return best;
  }

  private checkAgentChildProcess(parentPid: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        exec(
          `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${parentPid}' | ForEach-Object { $_.Name + ' ' + $_.CommandLine }"`,
          { timeout: 1100 },
          (err, stdout) => {
            if (err) {
              resolve(false);
              return;
            }
            const info = stdout.toLowerCase();
            resolve(/\bagy(?:\.exe|\.cmd)?\b/.test(info) || info.includes('claude'));
          }
        );
      } else {
        exec(`pgrep -P ${parentPid} -f 'agy|claude'`, { timeout: 900 }, (err, stdout) => {
          resolve(!err && Boolean(stdout.trim()));
        });
      }
    });
  }

  async getStatus(): Promise<{ attached: boolean; claudeRunning: boolean }> {
    const recent = this.getMostRecentSession();
    if (!recent) return { attached: false, claudeRunning: false };
    const attached = recent.clients.size > 0 || this.sessions.size > 0;
    const isAgentChild = await this.checkAgentChildProcess(recent.proc.pid);
    recent.claudeRunning = isAgentChild;
    return { attached, claudeRunning: isAgentChild };
  }

  async injectText(text: string): Promise<{ injected: boolean; reason?: string }> {
    const recent = this.getMostRecentSession();
    if (!recent) {
      return { injected: false, reason: 'No active terminal session' };
    }
    const status = await this.getStatus();
    if (!status.claudeRunning) {
      return { injected: false, reason: 'No live agent CLI (agy or claude) running in the embedded terminal' };
    }

    recent.lastUsedAt = Date.now();
    recent.proc.write(text);
    setTimeout(() => {
      try {
        recent.proc.write('\r');
      } catch {
        // ignore if exited
      }
    }, 150);

    return { injected: true };
  }

  closeAll() {
    for (const s of this.sessions.values()) {
      try {
        s.proc.kill();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
    this.wss.close();
  }
}
