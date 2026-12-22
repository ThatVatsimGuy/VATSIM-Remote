/**
 * End-to-end security between the iPhone and the PC. Uses only the standard Web Crypto API,
 * which Safari and Node.js both provide. The relay never has the keys made here, so it can
 * carry messages but cannot read, change or invent them. See docs/SECURITY-DESIGN.md.
 */
const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;
type Bytes = Uint8Array<ArrayBuffer>;
const DH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const DSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;

export function toB64(b: Uint8Array | ArrayBuffer): string {
  let s = '';
  for (const x of b instanceof Uint8Array ? b : new Uint8Array(b)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64(s: string): Bytes {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
function concat(...parts: ArrayBuffer[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(new Uint8Array(p), at); at += p.byteLength; }
  return out;
}

// ---------- identities ----------

export interface Identity { sign: CryptoKeyPair; dh: CryptoKeyPair; signPub: string; dhPub: string }

/** extractable is false on the iPhone: its private keys can be used but never copied out. */
export async function newIdentity(extractable: boolean): Promise<Identity> {
  const sign = await subtle.generateKey(DSA, extractable, ['sign', 'verify']) as CryptoKeyPair;
  const dh = await subtle.generateKey(DH, extractable, ['deriveBits']) as CryptoKeyPair;
  return withPublic(sign, dh);
}
const rawKey = async (k: CryptoKey) => toB64(await subtle.exportKey('raw', k) as ArrayBuffer);
async function withPublic(sign: CryptoKeyPair, dh: CryptoKeyPair): Promise<Identity> {
  return { sign, dh, signPub: await rawKey(sign.publicKey), dhPub: await rawKey(dh.publicKey) };
}
export interface SavedIdentity { sign: JsonWebKey; dh: JsonWebKey }
export async function saveIdentity(id: Identity): Promise<SavedIdentity> {
  return { sign: await subtle.exportKey('jwk', id.sign.privateKey) as JsonWebKey, dh: await subtle.exportKey('jwk', id.dh.privateKey) as JsonWebKey };
}
export async function loadIdentity(s: SavedIdentity): Promise<Identity> {
  const pub = (k: JsonWebKey): JsonWebKey => ({ kty: k.kty, crv: k.crv, x: k.x, y: k.y });
  return withPublic(
    { privateKey: await subtle.importKey('jwk', s.sign, DSA, true, ['sign']), publicKey: await subtle.importKey('jwk', pub(s.sign), DSA, true, ['verify']) },
    { privateKey: await subtle.importKey('jwk', s.dh, DH, true, ['deriveBits']), publicKey: await subtle.importKey('jwk', pub(s.dh), DH, true, []) });
}

/** A PC's address on the relay is a fingerprint of its key, so nobody else can claim it. */
export async function roomOf(signPub: string): Promise<string> {
  return hex(await subtle.digest('SHA-256', fromB64(signPub))).slice(0, 32);
}
export async function sign(key: CryptoKey, text: string): Promise<string> {
  return toB64(await subtle.sign(SIGN, key, te.encode(text)));
}
export async function verify(signPub: string, signature: string, text: string): Promise<boolean> {
  try {
    const key = await subtle.importKey('raw', fromB64(signPub), DSA, false, ['verify']);
    return await subtle.verify(SIGN, key, fromB64(signature), te.encode(text));
  } catch { return false; }
}

// ---------- relay login ----------

export const TOKEN_DAYS = 30;
/** Issued by the PC to one phone. The relay admits that phone until it expires. */
export interface Token { payload: string; signature: string }
export const loginText = (role: 'pc' | 'phone', room: string, nonce: string) => `vatsim-remote relay v1|${role}|${room}|${nonce}`;

export async function issueToken(pc: Identity, phoneSignPub: string): Promise<Token> {
  const payload = JSON.stringify({ room: await roomOf(pc.signPub), key: phoneSignPub, exp: Date.now() + TOKEN_DAYS * 86_400_000 });
  return { payload, signature: await sign(pc.sign.privateKey, `vatsim-remote token v1|${payload}`) };
}
export async function readToken(token: Token, pcSignPub: string, room: string): Promise<{ key: string; exp: number } | null> {
  if (!await verify(pcSignPub, token.signature, `vatsim-remote token v1|${token.payload}`)) return null;
  const p = JSON.parse(token.payload) as { room: unknown; key: unknown; exp: unknown };
  if (p.room !== room || typeof p.key !== 'string' || typeof p.exp !== 'number' || p.exp < Date.now()) return null;
  return { key: p.key, exp: p.exp };
}

// ---------- one-time pairing ----------

const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 16 characters, 80 random bits: far too many to guess, even for the relay itself. */
export function newCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => LETTERS[b & 31]).join('');
}
export function cleanCode(typed: string): string {
  return typed.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
}
async function hkdf(secret: Bytes, salt: Bytes, info: string, bytes: number): Promise<ArrayBuffer> {
  const k = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, k, bytes * 8);
}
const aes = (raw: ArrayBuffer) => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function pairingKeys(code: string): Promise<{ room: string; key: CryptoKey }> {
  const secret = te.encode(code), salt = te.encode('vatsim-remote pairing v1');
  return { room: hex(await hkdf(secret, salt, 'room', 16)), key: await aes(await hkdf(secret, salt, 'key', 32)) };
}
export async function seal(key: CryptoKey, from: 'pc' | 'phone', value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(from) }, key, te.encode(JSON.stringify(value)));
  return toB64(concat(iv.buffer, box));
}
export async function unseal<T>(key: CryptoKey, from: 'pc' | 'phone', text: string): Promise<T | null> {
  try {
    const b = fromB64(text);
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12), additionalData: te.encode(from) }, key, b.slice(12));
    return JSON.parse(td.decode(plain)) as T;
  } catch { return null; }
}

// ---------- encrypted session ----------

export async function newEphemeral(): Promise<{ pair: CryptoKeyPair; pub: string }> {
  const pair = await subtle.generateKey(DH, false, ['deriveBits']) as CryptoKeyPair;
  return { pair, pub: await rawKey(pair.publicKey) };
}
/**
 * Fresh keys for one connection. Mixing in both long-term keys proves who is at each end;
 * the one-time keys mean a recorded conversation can't be replayed or opened later.
 */
export async function openSession(o: {
  role: 'pc' | 'phone'; room: string; phoneKey: string; phoneEph: string; pcEph: string;
  myEph: CryptoKeyPair; myDh: CryptoKey; theirEph: string; theirDh: string;
}): Promise<Session> {
  const agree = async (mine: CryptoKey, theirs: string) =>
    subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', fromB64(theirs), DH, false, []) } as unknown as Parameters<typeof subtle.deriveBits>[0], mine, 256);
  const secret = concat(await agree(o.myEph.privateKey, o.theirEph), await agree(o.myDh, o.theirDh));
  const salt = new Uint8Array(await subtle.digest('SHA-256', te.encode(['vatsim-remote session v1', o.room, o.phoneKey, o.phoneEph, o.pcEph].join('|'))));
  const pc = await aes(await hkdf(secret, salt, 'from pc', 32));
  const phone = await aes(await hkdf(secret, salt, 'from phone', 32));
  return o.role === 'pc' ? new Session(pc, phone) : new Session(phone, pc);
}

/** Every message has the next number in line. A repeated, dropped or altered one is an error. */
export class Session {
  private out = 0;
  private in = 0;
  private sending: Promise<unknown> = Promise.resolve();
  private receiving: Promise<unknown> = Promise.resolve();
  constructor(private readonly outKey: CryptoKey, private readonly inKey: CryptoKey) {}
  private static iv(n: number): Bytes {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, BigInt(n));
    return iv;
  }
  /** Encrypts and hands over in order. */
  send(value: unknown, deliver: (text: string) => void): Promise<void> {
    const iv = Session.iv(this.out++);
    const box = subtle.encrypt({ name: 'AES-GCM', iv }, this.outKey, te.encode(JSON.stringify(value)));
    const done = this.sending.then(async () => deliver(toB64(await box)));
    this.sending = done.catch(() => {});
    return done;
  }
  receive(text: string): Promise<unknown> {
    const iv = Session.iv(this.in++);
    const done = this.receiving.then(async () => JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv }, this.inKey, fromB64(text)))) as unknown);
    this.receiving = done.catch(() => {});
    return done;
  }
}
