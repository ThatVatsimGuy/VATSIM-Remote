import { useEffect, useRef, useState } from 'react';
import type { Status } from '../shared/types.ts';
import { Atc } from './Atc.tsx';
import { Pair } from './Pair.tsx';
import { direct } from './transport.ts';
import { relayTransport } from './relayTransport.ts';
import { holdPass, installed, takeCode } from './link.ts';
import { useRemote } from './useRemote.ts';

/** Filled in when the public app is built. Empty in the copy your own PC serves through Tailscale. */
const transport = __RELAY_URL__ ? relayTransport(__RELAY_URL__) : direct;
transport.onPass = holdPass;

/** Opened from a QR code or a new Home Screen icon: pair straight away, with nothing to tap. */
const linked = transport.relay ? takeCode() : null;
const pairing = linked ? transport.pair(linked) : null;

type Tone = 'good' | 'bad' | 'idle';

function ago(t: number | null, now: number): string {
  if (t === null) return 'Never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 6) return 'Just now';
  if (s < 60) return `${s} s ago`;
  return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function Success({ status, done }: { status: Status; done: () => void }) {
  // In the Home Screen app there is nothing left to do, so move on by itself.
  useEffect(() => { if (!installed) return; const t = setTimeout(done, 2500); return () => clearTimeout(t); }, []);
  return (
    <main className="pair success">
      <svg viewBox="0 0 64 64" width="88" height="88" aria-hidden="true"><circle cx="32" cy="32" r="30" /><path d="M19 33l9 9 18-19" /></svg>
      <h1 role="status">Connected to your PC</h1>
      <p>{status.vatsim === 'connected' ? <>vPilot is online as <b>{status.callsign}</b>.</> : status.handoff === 'online' ? 'vPilot is running.' : 'This phone is paired. Start vPilot when you want to fly.'}</p>
      {!installed && transport.relay && <div className="tip"><b>Keep it as an app</b><p>Tap <b>Share</b>, then <b>Add to Home Screen</b>. Share may be behind the <b>•••</b> button.</p></div>}
      <button className="primary" onClick={done}>Continue</button>
    </main>
  );
}

function Row({ name, value, tone }: { name: string; value: string; tone: Tone }) {
  return <li className={tone}><i aria-hidden="true" /><span>{name}</span><b>{value}</b></li>;
}

export function App() {
  const r = useRemote(transport, pairing);
  const [linkResult, setLinkResult] = useState<string | null | undefined>(pairing ? undefined : null); // undefined = still pairing
  const [fresh, setFresh] = useState(false); // paired just now, success not shown yet
  useEffect(() => { void pairing?.then((error) => { setLinkResult(error); setFresh(!error); }); }, []);
  const pair = async (code: string) => { const error = await r.pair(code); if (!error) setFresh(true); return error; };
  const { link, status, problem } = r;
  const [now, setNow] = useState(Date.now());
  const [dismissed, setDismissed] = useState<string | null>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const op = status?.operation ?? null;
  const waiting = r.sending || op?.phase === 'waiting';
  const vatsim = status?.vatsim ?? 'unknown';
  const callsign = status?.callsign ?? null;
  const ready = vatsim === 'connected' && status!.supported && !waiting;

  // Close the question if the answer no longer makes sense.
  useEffect(() => { if (!ready) sheet.current?.close(); }, [ready]);

  if (linkResult === undefined || (fresh && link === 'checking')) return <main className="pair success"><h1 role="status">Connecting to your PC…</h1></main>;
  if (link === 'notPaired') return <Pair pair={pair} relay={transport.relay} failed={linkResult} />;
  // Shown only when the PC's own encrypted status has arrived.
  if (fresh && link === 'online' && status) return <Success status={status} done={() => setFresh(false)} />;

  const handoff = status?.handoff;
  const notice = problem
    ?? (link === 'refused' ? { title: 'Access refused', message: 'Your PC only accepts devices on your own Tailscale network. Check the account in the Tailscale app.' }
      : link === 'unreachable' ? { title: 'PC unreachable', message: `${transport.relay ? 'Check this phone\'s internet, and that' : 'Check that Tailscale is on, and that'} your PC is awake and online. Trying again.` }
      : op && op.phase !== 'waiting' && op.phase !== 'confirmed' && op.id !== dismissed ? { title: op.phase === 'failed' ? 'Not disconnected' : 'Not confirmed', message: op.message }
      : handoff === 'offline' ? { title: 'vPilot not running', message: 'Your PC is online, but vPilot is closed.' }
      : handoff === 'notPaired' ? { title: 'Setup not finished', message: 'On your PC, open VATSIM Remote and press Pair with Handoff.' }
      : handoff === 'certificateChanged' ? { title: 'Security check failed', message: 'Handoff\'s certificate has changed. Open VATSIM Remote on your PC to pair again.' }
      : status && handoff === 'online' && status.pluginVersion && !status.supported ? { title: 'Handoff is too old', message: 'Install Handoff 0.8.0 or newer on the PC.' }
      : null);
  const canDismiss = !!problem || (!!op && op.phase !== 'waiting' && notice?.message === op.message);
  const confirmed = op?.phase === 'confirmed' && vatsim === 'disconnected';

  const headline = confirmed ? 'DISCONNECTED' : vatsim === 'connected' ? 'Connected' : vatsim === 'disconnected' ? 'Offline' : link === 'checking' ? 'Checking' : 'Unknown';

  return (
    <main className="dash">
      <header>VATSIM Remote</header>
      <div className="mid">
        <section className={`hero ${confirmed ? 'done' : vatsim}`} aria-live="polite">
          <span>VATSIM</span>
          <h1>{headline}</h1>
          <p>{confirmed ? 'Confirmed by vPilot' : vatsim === 'unknown' ? 'Status can\'t be read right now' : vatsim === 'connected' ? 'Your flight is on the network' : 'No active session'}</p>
          <dl><dt>Callsign</dt><dd className={callsign ? '' : 'none'}>{callsign ?? (vatsim === 'unknown' ? 'Unknown' : 'None')}</dd></dl>
        </section>
        <ul>
          <Row name="PC" value={link === 'online' ? 'Online' : link === 'checking' ? 'Checking' : 'Unreachable'} tone={link === 'online' ? 'good' : link === 'checking' ? 'idle' : 'bad'} />
          <Row name="vPilot" value={!handoff ? 'Unknown' : handoff === 'online' ? 'Connected' : handoff === 'offline' ? 'Not running' : 'Needs pairing'} tone={!handoff ? 'idle' : handoff === 'online' ? 'good' : 'bad'} />
        </ul>
      {notice && <aside role="alert"><b>{notice.title}</b><p>{notice.message}</p>
        {canDismiss && <button onClick={() => { if (problem) r.clearProblem(); else setDismissed(op!.id); }}>Dismiss</button>}</aside>}
        {status?.alerts && <Atc status={status} send={r.sendAlerts} />}
        <p className="when">Last updated: {ago(r.lastUpdate, now).toLowerCase()}</p>
      </div>
      <footer>
        <button className="red" disabled={!ready} onClick={() => sheet.current?.showModal()}>{waiting ? 'Waiting for vPilot…' : 'DISCONNECT'}</button>
      </footer>
      <dialog ref={sheet} aria-labelledby="ask">
        <h2 id="ask">Disconnect {callsign}?</h2>
        <p>vPilot will leave VATSIM now. Your simulator keeps running.</p>
        <button className="red" onClick={() => { sheet.current?.close(); r.disconnect(); }}>Disconnect</button>
        <button className="quiet" autoFocus onClick={() => sheet.current?.close()}>Stay connected</button>
      </dialog>
    </main>
  );
}
