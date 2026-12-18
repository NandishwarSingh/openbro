import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

const RECORD_SIZE = 4096;
const MAX_PAYLOAD = 3000;
const TOKEN_LIFETIME = 3600;
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export type Subscription = { endpoint: string; p256dh: string; auth: string };
export type Vapid = { privateKey: string; publicKey: string; subject: string };

const b64 = (value: Buffer | string) => Buffer.from(value).toString("base64url");
const unb64 = (value: string) => Buffer.from(value, "base64url");

export function makeVapidKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { privateKey: b64(ecdh.getPrivateKey()), publicKey: b64(ecdh.getPublicKey()) };
}

export function readSubscription(value: unknown): Subscription | null {
  if (!value || typeof value !== "object") return null;
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 1000 || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((host) => host.test(url.hostname))) return null;
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys?.auth === "string" ? keys.auth : "";
  if (unb64(p256dh).length !== 65 || unb64(auth).length !== 16) return null;
  return { endpoint, p256dh, auth };
}

export function vapidToken({ privateKey, publicKey, subject }: Vapid, audience: string, now = Date.now()) {
  const raw = unb64(publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: privateKey, x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33, 65)) }, format: "jwk" });
  const unsigned = `${b64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + TOKEN_LIFETIME, sub: subject }))}`;
  return `${unsigned}.${b64(sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }))}`;
}

export function encrypt(plaintext: Buffer, uaPublic: Buffer, authSecret: Buffer, { serverPrivate, salt = randomBytes(16) }: { serverPrivate?: Buffer; salt?: Buffer } = {}) {
  const ecdh = createECDH("prime256v1");
  if (serverPrivate) ecdh.setPrivateKey(serverPrivate);
  else ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const asPublic = ecdh.getPublicKey();
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const contentKey = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

export async function sendPush(vapid: Vapid, subscription: Subscription, payload: object, { ttl = 3600, fetcher = fetch }: { ttl?: number; fetcher?: typeof fetch } = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  if (body.length > MAX_PAYLOAD) throw new Error("push payload too large");
  const endpoint = new URL(subscription.endpoint);
  const response = await fetcher(subscription.endpoint, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: {
      "content-type": "application/octet-stream",
      "content-encoding": "aes128gcm",
      ttl: String(ttl),
      urgency: "high",
      authorization: `vapid t=${vapidToken(vapid, `${endpoint.protocol}//${endpoint.host}`)}, k=${vapid.publicKey}`,
    },
    body: encrypt(body, unb64(subscription.p256dh), unb64(subscription.auth)),
  });
  await response.arrayBuffer().catch(() => null);
  return response.status;
}
