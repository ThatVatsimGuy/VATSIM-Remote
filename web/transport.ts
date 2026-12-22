import type { DisconnectRequest, ServerMessage } from '../shared/types.ts';

/** How the app reaches the PC: the cloud relay, or your own Tailscale network. */
export interface Transport {
  connect(on: {
    message(m: ServerMessage): void;
    /** Still linked to the relay, but the PC isn't there. */
    pcAway(): void;
    closed(why: 'lost' | 'notPaired' | 'refused'): void;
  }): { send(m: DisconnectRequest): boolean; close(): void };
  /** Returns an error message, or null on success. */
  pair(code: string): Promise<string | null>;
  /** A one-time pass arrived for this phone's Home Screen app. */
  onPass?: (code: string) => void;
  retryMs: number;
  relay: boolean;
}

/** The original route: straight to the PC, through Tailscale. */
export const direct: Transport = {
  relay: false,
  retryMs: 3000,
  connect(on) {
    let ws: WebSocket | null = null;
    let done = false;
    const end = (why: 'lost' | 'notPaired' | 'refused') => { if (done) return; done = true; on.closed(why); };
    (async () => {
      const abort = new AbortController();
      const t = setTimeout(() => abort.abort(), 6000);
      const r = await fetch('/api/session', { signal: abort.signal, cache: 'no-store' });
      clearTimeout(t);
      if (r.status === 403) return end('refused');
      if (!r.ok) return end('lost');
      if (!(await r.json()).paired) return end('notPaired');
      if (done) return;
      ws = new WebSocket(`wss://${location.host}/ws`);
      ws.onmessage = (e) => { if (!done) on.message(JSON.parse(e.data)); };
      ws.onclose = () => end('lost');
    })().catch(() => end('lost'));
    return {
      send(m) { if (ws?.readyState !== WebSocket.OPEN) return false; ws.send(JSON.stringify(m)); return true; },
      close() { done = true; ws?.close(); },
    };
  },
  async pair(code) {
    try {
      const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      return r.ok ? null : (await r.json()).error as string;
    } catch { return 'Your PC could not be reached. Check that Tailscale is on.'; }
  },
};
