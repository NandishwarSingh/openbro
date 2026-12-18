const SHELL = "openbro-shell";
const FILES = ["/", "/style.css", "/chat.js", "/icons.js", "/recorder.js", "/audio.js", "/capture.js", "/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png", "/fonts/atkinson-400.woff2", "/fonts/atkinson-600.woff2", "/fonts/atkinson-700.woff2"];
const CODE = ["/", "/style.css", "/chat.js", "/icons.js", "/recorder.js", "/audio.js", "/capture.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !FILES.includes(url.pathname)) return;
  event.respondWith(shell(event, url.pathname));
});

async function shell(event, path) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(path);
  const update = fetch(event.request, { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return null;
      const changed = cached && CODE.includes(path) && (await cached.clone().text()) !== (await response.clone().text());
      await cache.put(path, response.clone());
      if (changed) for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage({ type: "updated" });
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(update);
    return cached;
  }
  return (await update) ?? Response.error();
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {}
  event.waitUntil(
    self.registration.showNotification(data.title || "OpenBro", {
      body: data.body || "",
      tag: data.id ? `m${data.id}` : "openbro",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: data.url || "/", id: data.id ?? null },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { url, id } = event.notification.data ?? {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: "open", id });
        return;
      }
      await self.clients.openWindow(url || "/");
    })(),
  );
});
