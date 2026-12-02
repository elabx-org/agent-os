/**
 * The link sealed between a machine and the hub that proved its identity
 * (lib/link/hub-pin.ts). Each side brings a one-time X25519 key for this
 * connection (hello's linkKey, the challenge's linkKey). The hub signs both
 * inside its identity proof, so nothing in between can swap them, and the
 * machine signs both inside its own proof. From the challenge on, every
 * message either way is AES-256-GCM under keys only the two ends can work
 * out, counted per direction: nothing can be read, added, replayed,
 * reordered or changed on the way, even over a plain-http hubUrl.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
} from "crypto";
import type { WebSocket } from "ws";
import { isPublicKey } from "./keys";

/** What sealing adds to a message: its kind (1 byte) and the GCM tag */
export const SEAL_OVERHEAD = 17;

export interface LinkKey {
  /** Raw 32-byte X25519 public key, base64url */
  publicKey: string;
  privateKey: KeyObject;
}

/** A one-time key for one connection; never stored */
export function newLinkKey(): LinkKey {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: String(publicKey.export({ format: "jwk" }).x),
    privateKey,
  };
}

/** A message's number as its GCM nonce; a key never sees one twice */
const ivOf = (count: number) => {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(Math.floor(count / 2 ** 32), 4);
  iv.writeUInt32BE(count >>> 0, 8);
  return iv;
};

export class Seal {
  private sent = 0;
  private opened = 0;

  constructor(
    private sendKey: Buffer,
    private openKey: Buffer
  ) {}

  seal(data: Buffer, binary: boolean): Buffer {
    const cipher = createCipheriv("aes-256-gcm", this.sendKey, ivOf(this.sent));
    this.sent++;
    const body = Buffer.concat([
      cipher.update(Buffer.of(binary ? 1 : 0)),
      cipher.update(data),
      cipher.final(),
    ]);
    return Buffer.concat([body, cipher.getAuthTag()]);
  }

  /** The next message from the other end, or null: not from it, or not next */
  open(frame: Buffer): { data: Buffer; binary: boolean } | null {
    if (frame.length < SEAL_OVERHEAD) return null;
    let plain: Buffer;
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.openKey,
        ivOf(this.opened)
      );
      decipher.setAuthTag(frame.subarray(frame.length - 16));
      plain = Buffer.concat([
        decipher.update(frame.subarray(0, frame.length - 16)),
        decipher.final(),
      ]);
    } catch {
      return null;
    }
    if (plain[0] !== 0 && plain[0] !== 1) return null;
    this.opened++;
    return { data: plain.subarray(1), binary: plain[0] === 1 };
  }
}

/**
 * The seal for one end of a connection. `transcript` is the text the hub
 * signed (hubProofText) and the hub's identity key: both ends must agree
 * on it, so a connection that was tampered with gets keys that don't match.
 * Throws on a key that isn't one.
 */
export function linkSeal(
  role: "hub" | "machine",
  mine: LinkKey,
  theirs: string,
  transcript: string
): Seal {
  if (!isPublicKey(theirs)) throw new Error("not a link key");
  const shared = diffieHellman({
    privateKey: mine.privateKey,
    publicKey: createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: theirs },
      format: "jwk",
    }),
  });
  const salt = createHash("sha256").update(transcript).digest();
  const key = (info: string) =>
    Buffer.from(hkdfSync("sha256", shared, salt, info, 32));
  const toMachine = key("agentos-link-seal hub to machine");
  const toHub = key("agentos-link-seal machine to hub");
  return role === "hub"
    ? new Seal(toMachine, toHub)
    : new Seal(toHub, toMachine);
}

const asBuffer = (data: unknown): Buffer => {
  if (typeof data === "string") return Buffer.from(data);
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data));
};

/**
 * Every later ws.send on this socket goes out sealed, whoever calls it.
 * Sealed messages travel as binary; their own kind is inside.
 */
export function sealSocket(ws: WebSocket, seal: Seal): void {
  const send = ws.send.bind(ws) as (
    data: Buffer,
    options: object,
    cb?: (error?: Error) => void
  ) => void;
  ws.send = ((
    data: unknown,
    options?: { binary?: boolean } | ((error?: Error) => void),
    cb?: (error?: Error) => void
  ) => {
    if (typeof options === "function") {
      cb = options;
      options = {};
    }
    const binary = options?.binary ?? typeof data !== "string";
    send(seal.seal(asBuffer(data), binary), { ...options, binary: true }, cb);
  }) as WebSocket["send"];
}
