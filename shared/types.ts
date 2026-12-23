/** Messages between the iPhone app and the Windows companion service. */

export type HandoffState = 'notPaired' | 'offline' | 'online' | 'certificateChanged';
export type VatsimState = 'unknown' | 'connected' | 'disconnected';

/** One press of DISCONNECT. "confirmed" is only ever set from vPilot's own answer. */
export interface Operation {
  id: string;
  phase: 'waiting' | 'confirmed' | 'failed' | 'unconfirmed';
  callsign: string | null;
  message: string;
}

export interface Status {
  type: 'status';
  serverTime: number;
  handoff: HandoffState;
  vatsim: VatsimState;
  callsign: string | null;
  pluginVersion: string | null;
  /** The installed Handoff version supports disconnectNetwork. */
  supported: boolean;
  lastHandoffUpdate: number | null;
  operation: Operation | null;
  /** Controllers that matter to this flight. Missing when the PC runs a version before 2.1. */
  atc?: Controller[];
  /** ATC alerts for the phone receiving this status. */
  alerts?: { key: string; on: boolean; problem: string | null };
}

export interface Controller { callsign: string; name: string; frequency: string }

export interface DisconnectRequest {
  type: 'disconnect';
  id: string;
  /** serverTime of the newest status the phone holds. Stops a delayed press acting late. */
  asOf: number;
}

/** Switch ATC alerts on (with this phone's notification address) or off (null). */
export interface AlertsRequest { type: 'alerts'; subscription: unknown }
export type PhoneMessage = DisconnectRequest | AlertsRequest;

export interface Rejected { type: 'rejected'; id: string; message: string }
export type ServerMessage = Status | Rejected;

/** Extra messages used only inside an encrypted relay session. */
export type RelaySecret = ServerMessage
  | { type: 'token'; payload: string; signature: string }
  | { type: 'removed' }
  /** A one-time pass for this same phone's Home Screen app. */
  | { type: 'pass'; code: string };

/** Outer frames that the relay sees. `d` is encrypted, or a public key exchange. */
export type Frame =
  | { t: 'challenge'; nonce: string }
  | { t: 'auth'; key?: string; signature?: string; token?: { payload: string; signature: string } }
  | { t: 'ok' }
  | { t: 'pc'; online: boolean }
  | { t: 'phone'; id: string; online: boolean }
  | { t: 'msg'; from?: string; to?: string; k: 'hello' | 'welcome' | 'data' | 'unknown' | 'pair'; d: string; key?: string };
