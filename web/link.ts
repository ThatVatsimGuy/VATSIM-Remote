import { cleanCode } from '../shared/secure.ts';

export const installed = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const USED = 'last-pass';

/**
 * The code this page was opened with, if any. It sits after the # in the address, which
 * browsers never send to a website.
 *   #CODE       from the QR code on the PC
 *   #app=CODE   the pass saved in the Home Screen icon; the same icon keeps it for ever, so try it once
 */
export function takeCode(): string | null {
  const hash = location.hash.slice(1);
  const pass = hash.startsWith('app=');
  const code = cleanCode(pass ? hash.slice(4) : hash);
  if (code.length !== 16 || (pass && !installed)) return null;
  if (installed) {
    try { if (localStorage.getItem(USED) === code) return null; localStorage.setItem(USED, code); } catch { /* it simply won't work twice */ }
  }
  history.replaceState(null, '', location.pathname);
  return code;
}
/** Puts the pass in the address, so that Add to Home Screen keeps it in the icon. */
export function holdPass(code: string): void {
  if (!installed) history.replaceState(null, '', `${location.pathname}#app=${code}`);
}
