import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerMessage, Status } from '../shared/types.ts';
import type { Transport } from './transport.ts';

export type Link = 'checking' | 'online' | 'unreachable' | 'notPaired' | 'refused';
/** The outcome of this phone's own last press, when the PC never took it on. */
export interface Problem { title: string; message: string }

const SILENCE_MS = 12_000; // the PC speaks every 4 s
const ACK_MS = 6000;

export function useRemote(transport: Transport, waitFor: Promise<unknown> | null) {
  const [link, setLink] = useState<Link>('checking');
  const [status, setStatus] = useState<Status | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const conn = useRef<ReturnType<Transport['connect']> | null>(null);
  const lastHeard = useRef(0);
  const latest = useRef<Status | null>(null);
  const sendingRef = useRef<string | null>(null);
  const reconnect = useRef<() => void>(() => {});

  const setPress = (id: string | null) => { sendingRef.current = id; setSending(id); };

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let unpaired = false;

    /** Clears everything on screen: old status is never shown as if it were current. */
    const blank = (l: Link) => {
      latest.current = null;
      setStatus(null);
      setLink(l);
      if (sendingRef.current) {
        setPress(null);
        setProblem({ title: 'Not confirmed', message: 'The connection to your PC dropped before it answered. You may still be connected to VATSIM.' });
      }
    };

    function connect() {
      clearTimeout(timer);
      conn.current?.close();
      if (stopped) return;
      unpaired = false;
      lastHeard.current = Date.now();
      const mine = transport.connect({
        message(m: ServerMessage) {
          if (conn.current !== mine) return;
          lastHeard.current = Date.now();
          if (m.type === 'rejected') {
            if (m.id === sendingRef.current) { setPress(null); setProblem({ title: 'Not disconnected', message: m.message }); }
            return;
          }
          latest.current = m;
          setStatus(m);
          setLastUpdate(Date.now());
          setLink('online');
          if (m.operation && m.operation.id === sendingRef.current) setPress(null);
        },
        pcAway() { if (conn.current === mine) blank('unreachable'); },
        closed(why) {
          if (conn.current !== mine || stopped) return;
          conn.current = null;
          blank(why === 'lost' ? 'unreachable' : why);
          unpaired = why === 'notPaired'; // stay on the pairing screen until a code is entered
          if (!unpaired) timer = window.setTimeout(connect, transport.retryMs);
        },
      });
      conn.current = mine;
    }
    reconnect.current = connect;
    // If the page was opened from a QR code, pair first and connect after.
    if (waitFor) void waitFor.then(connect); else connect();

    const watch = setInterval(() => {
      if (latest.current && Date.now() - lastHeard.current > SILENCE_MS) { blank('unreachable'); connect(); }
    }, 1000);
    // iOS freezes the app in the background, so an old connection may be dead: start fresh.
    const wake = () => {
      if (unpaired || document.visibilityState !== 'visible' || Date.now() - lastHeard.current < 6000) return;
      blank('checking');
      connect();
    };
    document.addEventListener('visibilitychange', wake);
    return () => { stopped = true; clearTimeout(timer); clearInterval(watch); document.removeEventListener('visibilitychange', wake); conn.current?.close(); };
  }, [transport, waitFor]);

  const disconnect = useCallback(() => {
    setProblem(null);
    const known = latest.current;
    const id = crypto.randomUUID();
    if (!known || !conn.current?.send({ type: 'disconnect', id, asOf: known.serverTime })) {
      setProblem({ title: 'PC unreachable', message: 'Nothing was sent. You may still be connected to VATSIM.' });
      return;
    }
    setPress(id);
    setTimeout(() => {
      if (sendingRef.current !== id) return;
      setPress(null);
      setProblem({ title: 'Not confirmed', message: 'Your PC did not answer. You may still be connected to VATSIM.' });
    }, ACK_MS);
  }, []);

  const sendAlerts = useCallback((subscription: unknown) => conn.current?.send({ type: 'alerts', subscription }) ?? false, []);

  const pair = useCallback(async (code: string): Promise<string | null> => {
    const error = await transport.pair(code);
    if (error) return error;
    setLink('checking');
    reconnect.current();
    return null;
  }, [transport]);

  return { link, status, lastUpdate, sending: sending !== null, problem, clearProblem: () => setProblem(null), disconnect, pair, sendAlerts };
}
