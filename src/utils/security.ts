/**
 * Utility for generating and verifying time-limited HMAC-SHA256 tokens for stream URLs.
 */

async function getHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

function bufToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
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
 * Verifies if a stream token is valid and not expired for the given pickcode.
 */
export async function verifyStreamToken(
  pickcode: string,
  token: string,
  secret: string
): Promise<boolean> {
  if (!token || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const expiresAt = parseInt(parts[0], 10);
  if (isNaN(expiresAt)) return false;

  // Check expiration (allow 60s clock skew)
  const now = Math.floor(Date.now() / 1000);
  if (now > expiresAt + 60) {
    return false;
  }

  const expectedKey = await getHmacKey(secret);
  const data = new TextEncoder().encode(`${pickcode}:${expiresAt}`);
  const signatureBuf = await crypto.subtle.sign("HMAC", expectedKey, data);
  const expectedHex = bufToHex(signatureBuf);

  return parts[1] === expectedHex;
}
