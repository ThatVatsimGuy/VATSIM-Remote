import { useEffect, useRef, useState } from 'react';
import { cleanCode } from '../shared/secure.ts';
import { installed } from './link.ts';

/** Reads a pairing QR code with the camera. Pictures never leave the phone. */
function Scanner({ found, cancel }: { found: (code: string) => void; cancel: (error?: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let stopped = false;
    (async () => {
      const [{ default: jsQR }, media] = await Promise.all([import('jsqr'), navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })]);
      stream = media;
      if (stopped) return media.getTracks().forEach((t) => t.stop());
      const v = video.current!;
      v.srcObject = media;
      await v.play();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const look = () => {
        if (stopped) return;
        if (v.videoWidth) {
          const scale = Math.min(1, 640 / v.videoWidth);
          canvas.width = v.videoWidth * scale; canvas.height = v.videoHeight * scale;
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const text = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data ?? '';
          const code = cleanCode(text.split('#')[1] ?? '');
          if (code.length === 16) return found(code);
        }
        timer = window.setTimeout(look, 150);
      };
      look();
    })().catch(() => { if (!stopped) cancel('The camera could not be used. Type the code instead.'); });
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return <div className="scan"><video ref={video} playsInline muted /><p>Point at the QR code on your PC</p><button className="quiet" onClick={() => cancel()}>Cancel</button></div>;
}

export function Pair({ pair, relay, failed }: { pair: (c: string) => Promise<string | null>; relay: boolean; failed: string | null }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(installed ? null : failed);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [typing, setTyping] = useState(!relay);
  const length = relay ? 16 : 8;
  const clean = (v: string) => (relay ? cleanCode(v) : v.replace(/\D/g, '')).slice(0, length);

  const submit = async (c: string) => { setBusy(true); setError(await pair(c)); setBusy(false); };

  if (scanning) return <main className="pair"><h1>Scan the code</h1><Scanner found={(c) => { setScanning(false); void submit(c); }} cancel={(e) => { setScanning(false); setError(e ?? null); }} /></main>;
  return (
    <main className="pair">
      <h1>{relay && installed && failed ? 'One last scan' : 'Pair with your PC'}</h1>
      {!relay && !installed && <p className="tip">First add this app to your Home Screen: tap Share, then <b>Add to Home Screen</b>. Open it from there and pair, because Safari and the Home Screen app are paired separately.</p>}
      <p>On your PC, open VATSIM Remote and press <b>{relay ? 'Pair new phone' : 'Show a phone code'}</b>.</p>
      {relay && <button className="primary" disabled={busy} onClick={() => { setError(null); setScanning(true); }}>{busy ? 'Connecting…' : 'Scan the QR code'}</button>}
      {!typing && <p className="error" role="alert">{error}</p>}
      {!typing && <button className="link" onClick={() => setTyping(true)}>Type a code instead</button>}
      {typing && <form onSubmit={(e) => { e.preventDefault(); void submit(code); }}>
        <label htmlFor="code">{relay ? '16-character code' : '8-digit code'}</label>
        <input id="code" className={relay ? 'long' : ''} inputMode={relay ? 'text' : 'numeric'} autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off"
          value={relay ? code.replace(/(.{4})(?=.)/g, '$1 ') : code} onChange={(e) => setCode(clean(e.target.value))} />
        <p className="error" role="alert">{error}</p>
        <button className={relay ? 'quiet' : 'primary'} disabled={code.length !== length || busy}>Pair this iPhone</button>
      </form>}
    </main>
  );
}
