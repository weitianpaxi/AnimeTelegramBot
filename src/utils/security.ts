/**
 * Utility for generating and verifying time-limited HMAC-SHA256 tokens and constant-time comparisons.
 */

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

async function getHmacKey(secret: string): Promise<CryptoKey> {
  let cached = hmacKeyCache.get(secret);
  if (!cached) {
    if (hmacKeyCache.size >= 16) {
      hmacKeyCache.clear();
    }
    const enc = new TextEncoder();
    cached = crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
    hmacKeyCache.set(secret, cached);
  }
  return cached;
}

function bufToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function parseTokenParts(token: string): { expiresAt: number; sigBytes: Uint8Array } | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  if (!/^-?\d+$/.test(parts[0])) return null;

  const expiresAt = Number(parts[0]);
  if (!Number.isSafeInteger(expiresAt)) return null;

  // Check expiration (allow 60s clock skew)
  const now = Math.floor(Date.now() / 1000);
  if (now > expiresAt + 60) {
    return null;
  }

  const sigBytes = hexToBytes(parts[1]);
  if (!sigBytes) return null;

  return { expiresAt, sigBytes };
}

/**
 * Constant-time string comparison backed by Web Crypto HMAC verification.
 */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) {
    return false;
  }
  const enc = new TextEncoder();
  const key = (await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  )) as CryptoKey;
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(a));
  return crypto.subtle.verify("HMAC", key, sig, enc.encode(b));
}

/**
 * Generates a signed stream token valid for a given duration (default 30 days = 2592000s).
 */
export async function generateStreamToken(
  pickcode: string,
  secret: string,
  expiresInSeconds: number = 30 * 86400
): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const key = await getHmacKey(secret);
  const data = new TextEncoder().encode(`${pickcode}:${expiresAt}`);
  const signatureBuf = await crypto.subtle.sign("HMAC", key, data);
  const signatureHex = bufToHex(signatureBuf);
  return `${expiresAt}.${signatureHex}`;
}

/**
 * Verifies if a stream token is valid and not expired for the given pickcode using constant-time HMAC verification.
 */
export async function verifyStreamToken(
  pickcode: string,
  token: string,
  secret: string
): Promise<boolean> {
  if (!pickcode || !token || !secret) return false;
  const parsed = parseTokenParts(token);
  if (!parsed) return false;

  const key = await getHmacKey(secret);
  const data = new TextEncoder().encode(`${pickcode}:${parsed.expiresAt}`);
  return crypto.subtle.verify("HMAC", key, parsed.sigBytes, data);
}

/**
 * Generates a signed token for HLS segment/key proxy URLs (default 6 hours = 21600s).
 */
export async function generateTsToken(
  targetUrl: string,
  secret: string,
  expiresInSeconds: number = 21600
): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const key = await getHmacKey(secret);
  const data = new TextEncoder().encode(`ts:${targetUrl}:${expiresAt}`);
  const signatureBuf = await crypto.subtle.sign("HMAC", key, data);
  return `${expiresAt}.${bufToHex(signatureBuf)}`;
}

/**
 * Verifies a signed token for HLS segment/key proxy URLs using constant-time HMAC verification.
 */
export async function verifyTsToken(
  targetUrl: string,
  token: string,
  secret: string
): Promise<boolean> {
  if (!targetUrl || !token || !secret) return false;
  const parsed = parseTokenParts(token);
  if (!parsed) return false;

  const key = await getHmacKey(secret);
  const data = new TextEncoder().encode(`ts:${targetUrl}:${parsed.expiresAt}`);
  return crypto.subtle.verify("HMAC", key, parsed.sigBytes, data);
}
