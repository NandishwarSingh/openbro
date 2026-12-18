import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

const CHALLENGE_TTL = 5 * 60_000;
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

export type StoredPasskey = { id: string; publicKey: string; signCount: number };
export type Origin = { origin: string; rpId: string };

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();
const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64url");
const unb64 = (value: unknown) => (typeof value === "string" && /^[\w-]*$/.test(value) ? new Uint8Array(Buffer.from(value, "base64url")) : null);

export function decodeCbor(bytes: Uint8Array, start = 0): [unknown, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = start;
  if (at >= bytes.length) throw new Error("cbor: out of data");
  const head = bytes[at++];
  const major = head >> 5;
  const info = head & 31;
  let length: number;
  if (info < 24) length = info;
  else if (info === 24) length = bytes[at++];
  else if (info === 25) (length = view.getUint16(at)), (at += 2);
  else if (info === 26) (length = view.getUint32(at)), (at += 4);
  else throw new Error("cbor: unsupported length");
  if (major === 0) return [length, at];
  if (major === 1) return [-1 - length, at];
  if (major === 2 || major === 3) {
    if (at + length > bytes.length) throw new Error("cbor: out of data");
    const slice = bytes.slice(at, at + length);
    return [major === 2 ? slice : new TextDecoder("utf-8", { fatal: true }).decode(slice), at + length];
  }
  if (major === 4) {
    const items: unknown[] = [];
    for (let i = 0; i < length; i++) {
      const [item, next] = decodeCbor(bytes, at);
      items.push(item);
      at = next;
    }
    return [items, at];
  }
  if (major === 5) {
    const map = new Map<unknown, unknown>();
    for (let i = 0; i < length; i++) {
      const [key, afterKey] = decodeCbor(bytes, at);
      const [value, afterValue] = decodeCbor(bytes, afterKey);
      map.set(key, value);
      at = afterValue;
    }
    return [map, at];
  }
  if (major === 7 && info === 20) return [false, at];
  if (major === 7 && info === 21) return [true, at];
  if (major === 7 && info === 22) return [null, at];
  throw new Error("cbor: unsupported type");
}

function readAuthData(data: Uint8Array, rpId: string) {
  if (data.length < 37) throw new Error("authenticator data too short");
  if (!Buffer.from(data.subarray(0, 32)).equals(sha256(rpId))) throw new Error("wrong relying party");
  const flags = data[32];
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) throw new Error("user not verified");
  const signCount = new DataView(data.buffer, data.byteOffset + 33, 4).getUint32(0);
  return { flags, signCount };
}

function readClientData(json: Uint8Array, type: string, challenge: string, origins: Origin[]) {
  const data = JSON.parse(new TextDecoder().decode(json));
  if (data.type !== type) throw new Error("wrong ceremony");
  if (data.challenge !== challenge) throw new Error("wrong challenge");
  const origin = origins.find((allowed) => allowed.origin === data.origin);
  if (!origin) throw new Error("wrong origin");
  if (data.crossOrigin === true) throw new Error("cross-origin");
  return origin;
}

function coseToJwk(cose: Map<unknown, unknown>) {
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) throw new Error("only ES256 passkeys");
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error("bad key");
  return { kty: "EC", crv: "P-256", x: b64(x), y: b64(y) };
}

export function createCeremonies({ origins, now = () => Date.now() }: { origins: Origin[]; now?: () => number }) {
  const challenges = new Map<string, { kind: "register" | "login"; expires: number }>();

  function issue(kind: "register" | "login") {
    for (const [key, value] of challenges) if (value.expires < now()) challenges.delete(key);
    if (challenges.size > 200) challenges.clear();
    const challenge = b64(randomBytes(32));
    challenges.set(challenge, { kind, expires: now() + CHALLENGE_TTL });
    return challenge;
  }

  function take(kind: "register" | "login", clientDataJSON: Uint8Array) {
    const challenge = JSON.parse(new TextDecoder().decode(clientDataJSON)).challenge;
    const found = typeof challenge === "string" ? challenges.get(challenge) : undefined;
    if (!found || found.kind !== kind || found.expires < now()) throw new Error("unknown or expired challenge");
    challenges.delete(challenge);
    return challenge as string;
  }

  function originFor(host: string) {
    return origins.find((origin) => new URL(origin.origin).host === host) ?? null;
  }

  return {
    registerOptions(host: string, userId: string) {
      const origin = originFor(host);
      if (!origin) return null;
      return {
        challenge: issue("register"),
        rp: { id: origin.rpId, name: "OpenBro" },
        user: { id: userId, name: "openbro", displayName: "OpenBro" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        attestation: "none",
        timeout: CHALLENGE_TTL,
      };
    },
    loginOptions(host: string) {
      const origin = originFor(host);
      if (!origin) return null;
      return { challenge: issue("login"), rpId: origin.rpId, userVerification: "required", timeout: CHALLENGE_TTL };
    },
    register(response: unknown) {
      const body = response as { id?: unknown; response?: { clientDataJSON?: unknown; attestationObject?: unknown } };
      const clientDataJSON = unb64(body?.response?.clientDataJSON);
      const attestation = unb64(body?.response?.attestationObject);
      if (!clientDataJSON || !attestation) throw new Error("bad registration");
      const challenge = take("register", clientDataJSON);
      const origin = readClientData(clientDataJSON, "webauthn.create", challenge, origins);
      const [object] = decodeCbor(attestation);
      if (!(object instanceof Map)) throw new Error("bad attestation");
      const authData = object.get("authData");
      if (!(authData instanceof Uint8Array)) throw new Error("bad attestation");
      const { flags, signCount } = readAuthData(authData, origin.rpId);
      if (!(flags & FLAG_AT)) throw new Error("no credential");
      const idLength = new DataView(authData.buffer, authData.byteOffset + 53, 2).getUint16(0);
      const id = authData.slice(55, 55 + idLength);
      const [cose] = decodeCbor(authData, 55 + idLength);
      if (!(cose instanceof Map)) throw new Error("bad key");
      const jwk = coseToJwk(cose);
      createPublicKey({ key: jwk, format: "jwk" });
      if (typeof body.id !== "string" || body.id !== b64(id)) throw new Error("id mismatch");
      return { id: b64(id), publicKey: JSON.stringify(jwk), signCount };
    },
    login(response: unknown, find: (id: string) => StoredPasskey | null) {
      const body = response as { id?: unknown; response?: { clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown } };
      const clientDataJSON = unb64(body?.response?.clientDataJSON);
      const authData = unb64(body?.response?.authenticatorData);
      const signature = unb64(body?.response?.signature);
      if (!clientDataJSON || !authData || !signature || typeof body.id !== "string") throw new Error("bad login");
      const passkey = find(body.id);
      if (!passkey) throw new Error("unknown passkey");
      const challenge = take("login", clientDataJSON);
      const origin = readClientData(clientDataJSON, "webauthn.get", challenge, origins);
      const { signCount } = readAuthData(authData, origin.rpId);
      const key = createPublicKey({ key: JSON.parse(passkey.publicKey), format: "jwk" });
      if (!verify("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), key, signature)) throw new Error("bad signature");
      if ((signCount !== 0 || passkey.signCount !== 0) && signCount <= passkey.signCount) throw new Error("passkey counter went back");
      return { id: passkey.id, signCount };
    },
  };
}

export function readOrigins(value: string) {
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => URL.canParse(origin))
    .map((origin) => ({ origin: new URL(origin).origin, rpId: new URL(origin).hostname }));
}
