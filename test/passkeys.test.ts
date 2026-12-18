import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { decodeCbor } from "../src/passkeys";
import { openStore, type Store } from "../src/store";

const token = "p".repeat(64);
const HOST = "openbro.example";
const ORIGIN = `https://${HOST}`;
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();
const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");

function cbor(value: unknown): Buffer {
  const head = (major: number, length: number) => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 256) return Buffer.from([(major << 5) | 24, length]);
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(length, 1);
    return out;
  };
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  throw new Error("can't encode");
}

function authenticator(rpId = HOST) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const id = randomBytes(16);
  let counter = 0;
  const cose = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
  const data = ({ attested = false, flags = 0x05, rp = rpId, count = counter }: { attested?: boolean; flags?: number; rp?: string; count?: number } = {}) => {
    const fixed = Buffer.alloc(5);
    fixed[0] = flags | (attested ? 0x40 : 0);
    fixed.writeUInt32BE(count, 1);
    const parts = [sha256(rp), fixed];
    if (attested) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      parts.push(Buffer.alloc(16), length, id, cbor(cose));
    }
    return Buffer.concat(parts);
  };
  return {
    id: b64(id),
    create(options: { challenge: string }, { origin = ORIGIN, flags, rp }: { origin?: string; flags?: number; rp?: string } = {}) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin }));
      const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", data({ attested: true, flags, rp })]]));
      return { id: b64(id), rawId: b64(id), type: "public-key", response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject) } };
    },
    get(options: { challenge: string }, { origin = ORIGIN, flags, rp, count, type = "webauthn.get", key = privateKey }: { origin?: string; flags?: number; rp?: string; count?: number; type?: string; key?: typeof privateKey } = {}) {
      counter = count ?? counter + 1;
      const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge: options.challenge, origin }));
      const authenticatorData = data({ flags, rp, count: counter });
      const signature = sign("sha256", Buffer.concat([authenticatorData, sha256(clientDataJSON)]), key);
      return { id: b64(id), rawId: b64(id), type: "public-key", response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature), userHandle: null } };
    },
  };
}

function setup(store: Store = openStore(":memory:")) {
  const app = createApp({
    token,
    store,
    files: mkdtempSync(join(tmpdir(), "openbro-passkeys-")),
    origins: [{ origin: ORIGIN, rpId: HOST }],
    turnsPerMinute: 500,
    speak: async () => new Response("audio"),
    hear: async () => "",
    think: async () => "ok",
  });
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    handle(new Request(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  const get = (path: string, cookie = "") => handle(new Request(`http://${HOST}${path}`, { headers: { host: HOST, cookie } }));
  const pair = async () => (await (await handle(new Request(`http://${HOST}/api/pair`, { method: "POST", headers: { host: HOST, authorization: `Bearer ${token}` } }))).json()).code as string;
  return { app, store, handle, post, get, pair };
}

const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];

async function enroll(t: ReturnType<typeof setup>, device = authenticator()) {
  const code = await t.pair();
  const options = await (await t.post("/api/passkeys/register/options", { code })).json();
  const registered = await t.post("/api/passkeys/register", { response: device.create(options), name: "iPhone" }, { "x-forwarded-proto": "https" });
  expect(registered.status).toBe(201);
  return { device, cookie: cookieOf(registered), setCookie: registered.headers.get("set-cookie")! };
}

test("reads the CBOR passkeys send", () => {
  const [value] = decodeCbor(new Uint8Array(cbor(new Map<unknown, unknown>([["fmt", "none"], [1, 2], [-7, Buffer.from([1, 2])]]))));
  expect(value).toEqual(new Map<unknown, unknown>([["fmt", "none"], [1, 2], [-7, new Uint8Array([1, 2])]]));
});

test("a pairing code from the Mac sets up Face ID once, and that passkey signs in", async () => {
  const t = setup();
  expect((await t.handle(new Request(`http://${HOST}/api/pair`, { method: "POST", headers: { host: HOST } }))).status).toBe(401);
  expect((await t.post("/api/passkeys/register/options", {})).status).toBe(401);
  const code = await t.pair();
  expect(code).toMatch(/^\d{8}$/);
  const options = await (await t.post("/api/passkeys/register/options", { code })).json();
  expect(options).toMatchObject({ rp: { id: HOST, name: "OpenBro" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" }, attestation: "none" });
  expect((await t.post("/api/passkeys/register/options", { code })).status).toBe(401);
  const device = authenticator();
  const registered = await t.post("/api/passkeys/register", { response: device.create(options) }, { "x-forwarded-proto": "https" });
  expect(registered.status).toBe(201);
  const setCookie = registered.headers.get("set-cookie")!;
  for (const part of ["HttpOnly", "SameSite=Strict", "Secure", "Path=/"]) expect(setCookie).toContain(part);
  expect((await t.get("/api/messages", cookieOf(registered))).status).toBe(200);

  const login = await (await t.post("/api/passkeys/login/options", {})).json();
  expect(login).toMatchObject({ rpId: HOST, userVerification: "required" });
  const signedIn = await t.post("/api/passkeys/login", { response: device.get(login) });
  expect(signedIn.status).toBe(200);
  expect((await t.get("/api/messages", cookieOf(signedIn))).status).toBe(200);
  expect(await (await t.get("/api/session", cookieOf(signedIn))).json()).toEqual({ signedIn: true, passkeys: true });
});

test("five wrong codes burn the pairing code", async () => {
  const t = setup();
  const code = await t.pair();
  for (let i = 0; i < 5; i++) expect((await t.post("/api/passkeys/register/options", { code: code === "00000000" ? "11111111" : "00000000" })).status).toBe(401);
  expect((await t.post("/api/passkeys/register/options", { code })).status).toBe(401);
});

test("a signed-in device can add another passkey without a code", async () => {
  const t = setup();
  const { cookie } = await enroll(t);
  const options = await (await t.post("/api/passkeys/register/options", {}, { cookie })).json();
  expect((await t.post("/api/passkeys/register", { response: authenticator().create(options) })).status).toBe(201);
});

test("refuses forged, replayed or unverified passkey sign-ins", async () => {
  const t = setup();
  const { device } = await enroll(t);
  const stranger = authenticator();
  const { privateKey: otherKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const tries: [string, (options: { challenge: string }) => unknown][] = [
    ["another site", (o) => device.get(o, { origin: "https://evil.example" })],
    ["another relying party", (o) => device.get(o, { rp: "evil.example" })],
    ["no Face ID", (o) => device.get(o, { flags: 0x01 })],
    ["wrong ceremony", (o) => device.get(o, { type: "webauthn.create" })],
    ["wrong key", (o) => device.get(o, { key: otherKey })],
    ["unknown passkey", (o) => stranger.get(o)],
    ["made-up challenge", () => device.get({ challenge: b64(randomBytes(32)) })],
  ];
  for (const [, forge] of tries) {
    const options = await (await t.post("/api/passkeys/login/options", {})).json();
    const response = await t.post("/api/passkeys/login", { response: forge(options) });
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  }
  const options = await (await t.post("/api/passkeys/login/options", {})).json();
  const good = device.get(options, { count: 50 });
  expect((await t.post("/api/passkeys/login", { response: good })).status).toBe(200);
  expect((await t.post("/api/passkeys/login", { response: good })).status).toBe(401);
  const rewound = await (await t.post("/api/passkeys/login/options", {})).json();
  expect((await t.post("/api/passkeys/login", { response: device.get(rewound, { count: 10 }) })).status).toBe(401);
  expect((await t.post("/api/passkeys/login/options", {}, { origin: "https://evil.example" })).status).toBe(403);
});

test("registration only takes this site, Face ID and a key it can use", async () => {
  const t = setup();
  for (const options of [{ origin: "https://evil.example" }, { flags: 0x01 }, { rp: "evil.example" }]) {
    const code = await t.pair();
    const issued = await (await t.post("/api/passkeys/register/options", { code })).json();
    expect((await t.post("/api/passkeys/register", { response: authenticator().create(issued, options) })).status).toBe(401);
  }
  expect(t.store.passkeyCount()).toBe(0);
});

test("without a passkey session every page API is closed", async () => {
  const t = setup();
  for (const [method, path] of [["GET", "/api/messages"], ["POST", "/api/messages"], ["POST", "/api/voice"], ["POST", "/api/files"], ["GET", "/api/files/AAAAAAAAAAAAAAAA"], ["GET", "/api/files/AAAAAAAAAAAAAAAA/preview"], ["GET", "/api/events"], ["POST", "/api/presence"], ["GET", "/api/push/key"], ["POST", "/api/push/subscription"], ["POST", "/api/messages/1/retry"]]) {
    const response = await t.handle(new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, origin: ORIGIN, cookie: "openbro_session=forged" } }));
    expect(`${method} ${path} ${response.status}`).toBe(`${method} ${path} 401`);
  }
  expect((await t.post("/api/session", { token })).status).toBe(405);
});

test("a passkey session survives a restart of the service", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "openbro-restart-")), "openbro.db");
  const first = setup(openStore(path));
  const { cookie } = await enroll(first);
  first.store.close();
  const second = setup(openStore(path));
  expect((await second.get("/api/messages", cookie)).status).toBe(200);
});
