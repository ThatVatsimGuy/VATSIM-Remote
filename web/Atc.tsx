import { useEffect, useState } from 'react';
import type { Status } from '../shared/types.ts';
import { fromB64, toB64 } from '../shared/secure.ts';
import { installed } from './link.ts';

const supported = () => 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;

/** Asks iOS for permission and returns this phone's notification address for this PC. */
async function subscribe(key: string): Promise<PushSubscription> {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked. Turn them on in iPhone Settings, under Notifications, VATSIM Remote.');
  const { pushManager } = await navigator.serviceWorker.ready;
  const old = await pushManager.getSubscription();
  // A phone that was paired with another PC has an address only that PC could use.
  if (old && old.options.applicationServerKey && toB64(old.options.applicationServerKey) !== key) await old.unsubscribe();
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64(key) });
}

/** Controllers near the flight, and the switch for being told about new ones. */
export function Atc({ status, send }: { status: Status; send: (subscription: unknown) => boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alerts = status.alerts!;
  const near = status.atc ?? [];
  // The switch moves only when the PC reports the change, or a problem.
  useEffect(() => setBusy(false), [alerts.on, alerts.problem]);
  useEffect(() => { if (!busy) return; const t = setTimeout(() => { setBusy(false); setError('Your PC did not answer. Try again.'); }, 20_000); return () => clearTimeout(t); }, [busy]);

  const flip = async () => {
    setError(null);
    setBusy(true);
    try {
      const sent = send(alerts.on ? null : (await subscribe(alerts.key)).toJSON());
      if (!sent) throw new Error('Your PC could not be reached. Try again.');
    } catch (e) { setBusy(false); setError((e as Error).message || 'Alerts could not be switched on.'); }
  };
  const problem = error ?? alerts.problem;
  const usable = supported();

  return (
    <section className="atc">
      {status.vatsim === 'connected' && <>
        <h2>ATC near you</h2>
        {near.length === 0 ? <p>No controllers near you right now</p>
          : <ol>{near.slice(0, 4).map((c) => <li key={c.callsign}><span>{c.name}</span><b>{c.frequency}</b></li>)}</ol>}
        {near.length > 4 && <p>And {near.length - 4} more</p>}
      </>}
      <div className="switch">
        <span id="alerts">Alert me about new ATC</span>
        <button role="switch" aria-checked={alerts.on} aria-labelledby="alerts" aria-busy={busy} disabled={busy || (!usable && !alerts.on)} onClick={() => void flip()}><i /></button>
      </div>
      {!usable && !alerts.on && <p>{installed ? 'This phone needs iOS 16.4 or newer for alerts.' : 'Add this app to your Home Screen to get alerts.'}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
    </section>
  );
}
