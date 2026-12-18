// Bridge auth, same scheme as the HRMS Bridge (themanager edge/): the bridge signs "dalang-bridge:<unix seconds>"
// with an Ed25519 private key that stays on the Mac mini. Dalang holds only the public key, so there is no shared
// secret on the server side. Header: `Authorization: Bridge <unix seconds>.<base64 signature>`.
// Web Crypto only: works the same on Workers and Node.

const CONTEXT = "dalang-bridge";
export const CLOCK_SKEW_S = 120;

export const b64 = {
  enc(bytes: Uint8Array): string {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  },
  dec(s: string): Uint8Array {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

const message = (ts: number) => new TextEncoder().encode(`${CONTEXT}:${ts}`);

/** True when `header` is a fresh signature by the key whose raw 32-byte public half is `publicKeyB64`. */
export async function verifyBridge(publicKeyB64: string, header: string | null | undefined, nowS: number): Promise<boolean> {
  const m = header?.match(/^Bridge (\d{9,12})\.([A-Za-z0-9+/=_-]+)$/);
  if (!m || !publicKeyB64) return false;
  const ts = Number(m[1]);
  if (Math.abs(nowS - ts) > CLOCK_SKEW_S) return false;
  try {
    const key = await crypto.subtle.importKey("raw", b64.dec(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, b64.dec(m[2]!), message(ts));
  } catch {
    return false;
  }
}

// PKCS#8 wrapper for a raw 32-byte Ed25519 seed (what the HRMS Bridge keeps in BRIDGE_PRIVATE_KEY).
const PKCS8_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

/** Imports a base64 raw 32-byte private key (seed). */
export async function importBridgeKey(privateKeyB64: string): Promise<CryptoKey> {
  const seed = b64.dec(privateKeyB64);
  if (seed.length !== 32) throw new Error("DALANG_BRIDGE_PRIVATE_KEY harus 32 byte (base64)");
  const der = new Uint8Array([...PKCS8_PREFIX, ...seed]);
  return crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
}

/** The Authorization header value for now. Sign per request/connection: it is only valid for CLOCK_SKEW_S. */
export async function signBridge(key: CryptoKey, nowS: number): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, message(nowS)));
  return `Bridge ${nowS}.${b64.enc(sig)}`;
}
