import type { Frame, RelaySecret } from '../shared/types.ts';
import {
  cleanCode, loginText, newEphemeral, newIdentity, openSession, pairingKeys, roomOf, seal, sign, unseal,
  type Identity, type Session, type Token,
} from '../shared/secure.ts';
import type { Transport } from './transport.ts';

interface Pairing { me: Identity; pcSign: string; pcDh: string; token: Token }

// ---------- the phone's keys, kept in the browser's private storage for this app ----------

function db<T>(mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('vatsim-remote', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction('keys', mode);
      const r = act(t.objectStore('keys'));
      t.oncomplete = () => { open.result.close(); resolve(r.result); };
      t.onabort = () => { open.result.close(); reject(t.error); };
    };
  });
}
const load = () => db<Pairing | undefined>('readonly', (s) => s.get('pairing'));
const save = (p: Pairing) => db('readwrite', (s) => s.put(p, 'pairing'));

const installed = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function relayTransport(url: string): Transport {
  const self: Transport = {
    relay: true,
    retryMs: 5000,
    connect(on) {
      let ws: WebSocket | null = null;
      let session: Session | null = null;
      let done = false;
      let answer: ReturnType<typeof setTimeout> | undefined;
      let alive: ReturnType<typeof setInterval> | undefined;
      let renew: ReturnType<typeof setInterval> | undefined;
      const stop = () => { done = true; clearTimeout(answer); clearInterval(alive); clearInterval(renew); ws?.close(); };
      const end = (why: 'lost' | 'notPaired') => { if (done) return; stop(); on.closed(why); };
      const raw = (f: Frame) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(f)); };
      const secret = (m: unknown) => session?.send(m, (d) => raw({ t: 'msg', k: 'data', d })).catch(() => end('lost'));

      (async () => {
        const p = await load();
        if (!p) return end('notPaired');
        if (done) return;
        const room = await roomOf(p.pcSign);
        let eph: Awaited<ReturnType<typeof newEphemeral>> | null = null;
        const hello = async () => {
          session = null;
          eph = await newEphemeral();
          raw({ t: 'msg', k: 'hello', key: p.me.signPub, d: eph.pub });
          clearTimeout(answer);
          answer = setTimeout(() => end('lost'), 8000);
        };
        const receive = async (f: Frame) => {
          if (f.t === 'challenge') {
            raw({ t: 'auth', key: p.pcSign, token: p.token, signature: await sign(p.me.sign.privateKey, loginText('phone', room, f.nonce)) });
          } else if (f.t === 'pc') {
            if (f.online) await hello();
            else { session = null; clearTimeout(answer); clearInterval(alive); clearInterval(renew); alive = undefined; on.pcAway(); }
          } else if (f.t === 'msg' && f.k === 'welcome' && eph && !session) {
            session = await openSession({
              role: 'phone', room, phoneKey: p.me.signPub, phoneEph: eph.pub, pcEph: f.d,
              myEph: eph.pair, myDh: p.me.dh.privateKey, theirEph: f.d, theirDh: p.pcDh,
            });
          } else if (f.t === 'msg' && f.k === 'data' && session) {
            // Only the real PC can produce a message that opens with these keys.
            const m = await session.receive(f.d) as RelaySecret;
            if (done) return;
            clearTimeout(answer);
            if (!alive) {
              secret({ type: 'alive' });
              alive = setInterval(() => secret({ type: 'alive' }), 20_000);
              if (!installed) { secret({ type: 'pass' }); renew = setInterval(() => secret({ type: 'pass' }), 9 * 60_000); }
            }
            if (m.type === 'token') await save({ ...p, token: { payload: m.payload, signature: m.signature } });
            else if (m.type === 'removed') { await db('readwrite', (s) => s.delete('pairing')); end('notPaired'); }
            else if (m.type === 'pass') self.onPass?.(m.code);
            else on.message(m);
          } else if (f.t === 'msg' && f.k === 'unknown' && !session) end('notPaired');
        };
        ws = new WebSocket(`${url}/v1/room/${room}?role=phone`);
        answer = setTimeout(() => end('lost'), 10_000);
        let order = Promise.resolve();
        ws.onmessage = (e) => { order = order.then(() => (done ? undefined : receive(JSON.parse(e.data)))).catch(() => end('lost')); };
        ws.onclose = (e) => end(e.code === 4001 || e.code === 4003 ? 'notPaired' : 'lost');
      })().catch(() => end('lost'));

      return {
        send(m) { if (!session || ws?.readyState !== WebSocket.OPEN) return false; void secret(m); return true; },
        close: stop,
      };
    },

    async pair(typed) {
      const code = cleanCode(typed);
      if (code.length !== 16) return 'That code is not complete. It has 16 letters and numbers.';
      const { room, key } = await pairingKeys(code);
      const me = (await load().catch(() => undefined))?.me ?? await newIdentity(false);
      return new Promise((resolve) => {
        const ws = new WebSocket(`${url}/v1/pair/${room}?role=phone`);
        const finish = (r: string | null) => { clearTimeout(t); resolve(r); ws.close(); };
        const t = setTimeout(() => finish('Your PC did not answer. Press Pair new phone on it for a new code.'), 15_000);
        ws.onclose = () => finish('That code has expired or was already used. Press Pair new phone on your PC for a new one.');
        ws.onmessage = async (e) => {
          const f = JSON.parse(e.data) as Frame;
          if (f.t === 'ok') {
            const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Browser';
            ws.send(JSON.stringify({ t: 'msg', k: 'pair', d: await seal(key, 'phone', { sign: me.signPub, dh: me.dhPub, name, tab: !installed }) } satisfies Frame));
          } else if (f.t === 'msg' && f.k === 'pair') {
            const r = await unseal<{ sign: string; dh: string; token: Token }>(key, 'pc', f.d);
            if (!r) return finish('Your PC\'s answer could not be verified. Press Pair new phone on your PC for a new code.');
            try { await save({ me, pcSign: r.sign, pcDh: r.dh, token: r.token }); finish(null); }
            catch { finish('This browser would not save the pairing. Turn off Private Browsing.'); }
          }
        };
      });
    },
  };
  return self;
}
