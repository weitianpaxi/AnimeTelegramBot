/**
 * Pure TypeScript implementation of 115 proapi encryption and decryption.
 * Replaces the obsolete webapi.115.com/files/download with proapi.115.com/app/chrome/downurl.
 * Reference: 115优化大师 & 115decode_v2.0
 */

const KTS = [
  240, 229, 105, 174, 191, 220, 191, 138, 26, 69, 232, 190, 125, 166, 115, 184,
  222, 143, 231, 196, 69, 218, 134, 196, 155, 100, 139, 20, 106, 180, 241, 170,
  56, 1, 53, 158, 38, 105, 44, 134, 0, 107, 79, 165, 54, 52, 98, 166, 42, 150,
  104, 24, 242, 74, 253, 189, 107, 151, 143, 77, 143, 137, 19, 183, 108, 142,
  147, 237, 14, 13, 72, 62, 215, 47, 136, 216, 254, 254, 126, 134, 80, 149,
  79, 209, 235, 131, 38, 52, 219, 102, 123, 156, 126, 157, 122, 129, 50, 234,
  182, 51, 222, 58, 169, 89, 52, 102, 59, 170, 186, 129, 96, 72, 185, 213,
  129, 156, 248, 108, 132, 119, 255, 84, 120, 38, 95, 190, 232, 30, 54, 159,
  52, 128, 92, 69, 44, 155, 118, 213, 27, 143, 204, 195, 184, 245,
];

const KEY_S = [0x29, 0x23, 0x21, 0x5e];
const KEY_L = [120, 6, 173, 76, 51, 134, 93, 24, 76, 1, 63, 70];

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod === 1n) return 0n;
  let res = 1n;
  base = base % mod;
  while (exp > 0n) {
    if (exp % 2n === 1n) res = (res * base) % mod;
    exp = exp / 2n;
    base = (base * base) % mod;
  }
  return res;
}

function getRandomNonZeroByte(): number {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint8Array(1);
    while (true) {
      crypto.getRandomValues(buf);
      if (buf[0] !== 0) return buf[0];
    }
  }
  while (true) {
    const val = Math.floor(Math.random() * 256);
    if (val !== 0) return val;
  }
}

function stringToBytes(s: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < s.length; i++) {
    ret.push(s.charCodeAt(i) & 0xff);
  }
  return ret;
}

function bytesToString(b: number[]): string {
  let ret = "";
  for (let i = 0; i < b.length; i++) {
    ret += String.fromCharCode(b[i] & 0xff);
  }
  return ret;
}

export function md5(s: string): string {
  function cmn(q: number, a: number, b: number, x: number, s: number, t: number) {
    a = add32(add32(a, q), add32(x, t));
    return add32((a << s) | (a >>> (32 - s)), b);
  }
  function ff(a: number, b: number, c: number, d: number, x: number, s: number, t: number) {
    return cmn((b & c) | (~b & d), a, b, x, s, t);
  }
  function gg(a: number, b: number, c: number, d: number, x: number, s: number, t: number) {
    return cmn((b & d) | (c & ~d), a, b, x, s, t);
  }
  function hh(a: number, b: number, c: number, d: number, x: number, s: number, t: number) {
    return cmn(b ^ c ^ d, a, b, x, s, t);
  }
  function ii(a: number, b: number, c: number, d: number, x: number, s: number, t: number) {
    return cmn(c ^ (b | ~d), a, b, x, s, t);
  }
  function add32(a: number, b: number) {
    return (a + b) & 0xffffffff;
  }

  function md5cycle(x: number[], k: number[]) {
    let a = x[0],
      b = x[1],
      c = x[2],
      d = x[3];

    a = ff(a, b, c, d, k[0], 7, -680876936);
    d = ff(d, a, b, c, k[1], 12, -389564586);
    c = ff(c, d, a, b, k[2], 17, 606105819);
    b = ff(b, c, d, a, k[3], 22, -1044525330);
    a = ff(a, b, c, d, k[4], 7, -176418897);
    d = ff(d, a, b, c, k[5], 12, 1200080426);
    c = ff(c, d, a, b, k[6], 17, -1473231341);
    b = ff(b, c, d, a, k[7], 22, -45705983);
    a = ff(a, b, c, d, k[8], 7, 1770035416);
    d = ff(d, a, b, c, k[9], 12, -1958414417);
    c = ff(c, d, a, b, k[10], 17, -42063);
    b = ff(b, c, d, a, k[11], 22, -1990404162);
    a = ff(a, b, c, d, k[12], 7, 1804603682);
    d = ff(d, a, b, c, k[13], 12, -40341101);
    c = ff(c, d, a, b, k[14], 17, -1502002290);
    b = ff(b, c, d, a, k[15], 22, 1236535329);

    a = gg(a, b, c, d, k[1], 5, -165796510);
    d = gg(d, a, b, c, k[6], 9, -1069501632);
    c = gg(c, d, a, b, k[11], 14, 643717713);
    b = gg(b, c, d, a, k[0], 20, -373897302);
    a = gg(a, b, c, d, k[5], 5, -701558691);
    d = gg(d, a, b, c, k[10], 9, 38016083);
    c = gg(c, d, a, b, k[15], 14, -660478335);
    b = gg(b, c, d, a, k[4], 20, -405537848);
    a = gg(a, b, c, d, k[9], 5, 568446438);
    d = gg(d, a, b, c, k[14], 9, -1019803690);
    c = gg(c, d, a, b, k[3], 14, -187363961);
    b = gg(b, c, d, a, k[8], 20, 1163531501);
    a = gg(a, b, c, d, k[13], 5, -1444681467);
    d = gg(d, a, b, c, k[2], 9, -51403784);
    c = gg(c, d, a, b, k[7], 14, 1735328473);
    b = gg(b, c, d, a, k[12], 20, -1926607734);

    a = hh(a, b, c, d, k[5], 4, -378558);
    d = hh(d, a, b, c, k[8], 11, -2022574463);
    c = hh(c, d, a, b, k[11], 16, 1839030562);
    b = hh(b, c, d, a, k[14], 23, -35309556);
    a = hh(a, b, c, d, k[1], 4, -1530992060);
    d = hh(d, a, b, c, k[4], 11, 1272893353);
    c = hh(c, d, a, b, k[7], 16, -155497632);
    b = hh(b, c, d, a, k[10], 23, -1094730640);
    a = hh(a, b, c, d, k[13], 4, 681279174);
    d = hh(d, a, b, c, k[0], 11, -358537222);
    c = hh(c, d, a, b, k[3], 16, -722521979);
    b = hh(b, c, d, a, k[6], 23, 76029189);
    a = hh(a, b, c, d, k[9], 4, -640364487);
    d = hh(d, a, b, c, k[12], 11, -421815835);
    c = hh(c, d, a, b, k[15], 16, 530742520);
    b = hh(b, c, d, a, k[2], 23, -995338651);

    a = ii(a, b, c, d, k[0], 6, -198630844);
    d = ii(d, a, b, c, k[7], 10, 1126891415);
    c = ii(c, d, a, b, k[14], 15, -1416354905);
    b = ii(b, c, d, a, k[5], 21, -57434055);
    a = ii(a, b, c, d, k[12], 6, 1700485571);
    d = ii(d, a, b, c, k[3], 10, -1894986606);
    c = ii(c, d, a, b, k[10], 15, -1051523);
    b = ii(b, c, d, a, k[1], 21, -2054922799);
    a = ii(a, b, c, d, k[8], 6, 1873313359);
    d = ii(d, a, b, c, k[15], 10, -30611744);
    c = ii(c, d, a, b, k[6], 15, -1560198380);
    b = ii(b, c, d, a, k[13], 21, 1309151649);
    a = ii(a, b, c, d, k[4], 6, -145523070);
    d = ii(d, a, b, c, k[11], 10, -1120210379);
    c = ii(c, d, a, b, k[2], 15, 718787259);
    b = ii(b, c, d, a, k[9], 21, -343485551);

    x[0] = add32(a, x[0]);
    x[1] = add32(b, x[1]);
    x[2] = add32(c, x[2]);
    x[3] = add32(d, x[3]);
  }

  function md5blk(s: string): number[] {
    const md5blks: number[] = [];
    for (let i = 0; i < 64; i += 4) {
      md5blks[i >> 2] =
        s.charCodeAt(i) +
        (s.charCodeAt(i + 1) << 8) +
        (s.charCodeAt(i + 2) << 16) +
        (s.charCodeAt(i + 3) << 24);
    }
    return md5blks;
  }

  function md51(s: string): number[] {
    const n = s.length;
    const state = [1732584193, -271733879, -1732584194, 271733878];
    let i = 0;
    for (i = 64; i <= n; i += 64) {
      md5cycle(state, md5blk(s.substring(i - 64, i)));
    }
    s = s.substring(i - 64);
    const tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (i = 0; i < s.length; i++) {
      tail[i >> 2] |= s.charCodeAt(i) << ((i % 4) << 3);
    }
    tail[i >> 2] |= 0x80 << ((i % 4) << 3);
    if (i > 55) {
      md5cycle(state, tail);
      for (i = 0; i < 16; i++) tail[i] = 0;
    }
    tail[14] = n * 8;
    md5cycle(state, tail);
    return state;
  }

  function rhex(n: number): string {
    let s = "";
    for (let j = 0; j <= 3; j++) {
      s += ((n >> (j * 8)) & 255).toString(16).padStart(2, "0");
    }
    return s;
  }

  const x = md51(s);
  return rhex(x[0]) + rhex(x[1]) + rhex(x[2]) + rhex(x[3]);
}

const DEFAULT_RSA_N = BigInt(
  "0x8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b8602136477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad6338c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f10a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683"
);
const DEFAULT_RSA_E = BigInt("0x10001");

export class RSA115 {
  private n: bigint;
  private e: bigint;

  constructor(n: bigint = DEFAULT_RSA_N, e: bigint = DEFAULT_RSA_E) {
    this.n = n;
    this.e = e;
  }

  a2hex(byteArray: number[]): string {
    return byteArray.map((b) => (b & 0xff).toString(16).padStart(2, "0")).join("");
  }

  hex2a(hex: string): string {
    const codes: number[] = [];
    for (let i = 0; i < hex.length; i += 2) {
      codes.push(parseInt(hex.substr(i, 2), 16));
    }
    return String.fromCharCode(...codes);
  }

  pkcs1pad2(s: string, n: number): bigint | null {
    if (n < s.length + 11) return null;
    const ba: number[] = [];
    let i = s.length - 1;
    while (i >= 0 && n > 0) {
      ba[--n] = s.charCodeAt(i--) & 0xff;
    }
    ba[--n] = 0;
    while (n > 2) {
      ba[--n] = getRandomNonZeroByte();
    }
    ba[--n] = 2;
    ba[--n] = 0;
    return BigInt("0x" + this.a2hex(ba));
  }

  pkcs1unpad2(a: bigint): string {
    let b = a.toString(16);
    if (b.length % 2 !== 0) {
      b = "0" + b;
    }
    const c = this.hex2a(b);
    let i = 1;
    while (i < c.length && c.charCodeAt(i) !== 0) {
      i++;
    }
    return c.slice(i + 1);
  }

  encrypt(text: string): string {
    const m = this.pkcs1pad2(text, 0x80);
    if (m === null) return "";
    const c = modPow(m, this.e, this.n);
    let h = c.toString(16);
    while (h.length < 0x80 * 2) {
      h = "0" + h;
    }
    return h;
  }

  decrypt(text: string): string {
    if (!text) return "";
    const a = BigInt("0x" + this.a2hex(stringToBytes(text)));
    const c = modPow(a, this.e, this.n);
    return this.pkcs1unpad2(c);
  }
}

const rsaInstance = new RSA115();
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

function m115_getkey(length: number, key: number[] | null): number[] {
  if (key != null) {
    const results: number[] = [];
    for (let i = 0; i < length; i++) {
      results.push(((key[i] + KTS[length * i]) & 0xff) ^ KTS[length * (length - 1 - i)]);
    }
    return results;
  }
  return length === 12 ? KEY_L.slice(0) : KEY_S.slice(0);
}

function xor115_enc(src: number[], srclen: number, key: number[], keylen: number): number[] {
  const mod4 = srclen % 4;
  const ret: number[] = [];
  if (mod4 !== 0) {
    for (let i = 0; i < mod4; i++) {
      ret.push(src[i] ^ key[i % keylen]);
    }
  }
  for (let i = mod4; i < srclen; i++) {
    ret.push(src[i] ^ key[(i - mod4) % keylen]);
  }
  return ret;
}

export function m115SymEncode(src: number[], srclen: number, key1: number[], key2: number[] | null): number[] {
  const k1 = m115_getkey(4, key1);
  const k2 = m115_getkey(12, key2);
  let ret = xor115_enc(src, srclen, k1, 4);
  ret.reverse();
  return xor115_enc(ret, srclen, k2, 12);
}

export function m115SymDecode(src: number[], srclen: number, key1: number[], key2: number[] | null): number[] {
  const k1 = m115_getkey(4, key1);
  const k2 = m115_getkey(12, key2);
  let ret = xor115_enc(src, srclen, k2, 12);
  ret.reverse();
  return xor115_enc(ret, srclen, k1, 4);
}

export function m115AsymEncode(src: number[], srclen: number, rsa: RSA115 = rsaInstance): string {
  const m = 128 - 11;
  let ret = "";
  const chunks = Math.ceil(srclen / m);
  for (let i = 0; i < chunks; i++) {
    const start = i * m;
    const end = Math.min((i + 1) * m, srclen);
    ret += rsa.encrypt(bytesToString(src.slice(start, end)));
  }
  return toBase64(rsa.hex2a(ret));
}

export function m115AsymDecode(src: number[], srclen: number, rsa: RSA115 = rsaInstance): number[] {
  const m = 128;
  let ret = "";
  const chunks = Math.ceil(srclen / m);
  for (let i = 0; i < chunks; i++) {
    const start = i * m;
    const end = Math.min((i + 1) * m, srclen);
    ret += rsa.decrypt(bytesToString(src.slice(start, end)));
  }
  return stringToBytes(ret);
}

function toBase64(binaryStr: string): string {
  if (typeof btoa !== "undefined") {
    return btoa(binaryStr);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(binaryStr, "binary").toString("base64");
  }
  return "";
}

function fromBase64(base64Str: string): string {
  if (typeof atob !== "undefined") {
    return atob(base64Str);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(base64Str, "base64").toString("binary");
  }
  return "";
}

/**
 * Encodes UTF-8 payload for 115 proapi/app/chrome/downurl
 */
export function m115Encode(
  src: string,
  tm?: number,
  rsa: RSA115 = rsaInstance
): { data: string; key: number[] } {
  const timestamp = tm || Math.floor(Date.now() / 1000);
  const key = stringToBytes(md5(`!@###@#${timestamp}DFDR@#@#`));
  const utf8Bytes = Array.from(utf8Encoder.encode(src));
  let tmp = m115SymEncode(utf8Bytes, utf8Bytes.length, key, null);
  tmp = key.slice(0, 16).concat(tmp);

  return {
    data: m115AsymEncode(tmp, tmp.length, rsa),
    key,
  };
}

/**
 * Decodes encrypted UTF-8 response from 115 proapi/app/chrome/downurl
 */
export function m115Decode(src: string, key: number[], rsa: RSA115 = rsaInstance): string {
  let tmp = stringToBytes(fromBase64(src));
  tmp = m115AsymDecode(tmp, tmp.length, rsa);
  if (tmp.length < 16) {
    throw new Error("Invalid m115 encrypted payload");
  }
  const plainBytes = m115SymDecode(tmp.slice(16), tmp.length - 16, key, tmp.slice(0, 16));
  return utf8Decoder.decode(new Uint8Array(plainBytes));
}
