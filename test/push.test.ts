import { expect, test } from "bun:test";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from "node:crypto";
import { encrypt, makeVapidKeys, readSubscription, sendPush, vapidToken } from "../src/push";

const unb64 = (value: string) => Buffer.from(value, "base64url");

test("encrypts exactly like the RFC 8291 example", () => {
  const body = encrypt(Buffer.from("When I grow up, I want to be a watermelon"), unb64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"), unb64("BTBZMqHH6r4Tts7J_aSIgg"), {
    serverPrivate: unb64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
    salt: unb64("DGv6ra1nlYgDCS1FRnbzlw"),
  });
  expect(body.toString("base64url")).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a fresh message decrypts with the browser's key", () => {
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const body = encrypt(Buffer.from('{"body":"हो गया"}'), browser.getPublicKey(), auth);
  const salt = body.subarray(0, 16);
  const serverPublic = body.subarray(21, 86);
  const shared = browser.computeSecret(serverPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), serverPublic]), 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const sealed = body.subarray(86);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  expect(plain.subarray(0, -1).toString()).toBe('{"body":"हो गया"}');
  expect(plain.at(-1)).toBe(2);
});

test("signs a VAPID token the push service can check with the public key", () => {
  const keys = makeVapidKeys();
  const token = vapidToken({ ...keys, subject: "https://openbro.example" }, "https://web.push.apple.com", Date.UTC(2026, 11, 18));
  const [header, claims, signature] = token.split(".");
  expect(JSON.parse(unb64(header).toString())).toEqual({ typ: "JWT", alg: "ES256" });
  expect(JSON.parse(unb64(claims).toString())).toEqual({ aud: "https://web.push.apple.com", exp: Date.UTC(2026, 11, 18) / 1000 + 3600, sub: "https://openbro.example" });
  const raw = unb64(keys.publicKey);
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  expect(verify("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, unb64(signature))).toBe(true);
});

test("only takes subscriptions that point at a real push service", () => {
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  const keys = { p256dh: browser.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
  for (const endpoint of ["https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://db5p.notify.windows.com/w/?token=abc"]) {
    expect(readSubscription({ endpoint, keys })).toEqual({ endpoint, ...keys });
  }
  for (const endpoint of ["http://web.push.apple.com/abc", "https://evil.example/web.push.apple.com", "https://web.push.apple.com.evil.example/x", "https://169.254.169.254/latest", "not a url"]) {
    expect(readSubscription({ endpoint, keys })).toBeNull();
  }
  expect(readSubscription({ endpoint: "https://web.push.apple.com/abc", keys: { ...keys, auth: "short" } })).toBeNull();
});

test("posts the encrypted payload with VAPID, TTL and urgency", async () => {
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  const sent: { url: string; init: RequestInit }[] = [];
  const status = await sendPush({ ...makeVapidKeys(), subject: "https://openbro.example" }, { endpoint: "https://web.push.apple.com/abc", p256dh: browser.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 3).toString("base64url") }, { body: "hi" }, {
    fetcher: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(null, { status: 201 });
    }) as never,
  });
  expect(status).toBe(201);
  const headers = sent[0].init.headers as Record<string, string>;
  expect(sent[0].url).toBe("https://web.push.apple.com/abc");
  expect(headers["content-encoding"]).toBe("aes128gcm");
  expect(headers.ttl).toBe("3600");
  expect(headers.urgency).toBe("high");
  expect(headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  expect(sent[0].init.redirect).toBe("manual");
});
