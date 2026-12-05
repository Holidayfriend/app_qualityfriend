/* Caches the last opened housekeeping, to-do, and knowledge-chat reads. Writes are never cached. */
const READ_CACHE = "qf-read-v1";
const STATIC_CACHE = "qf-static-v1";
const PAGE_PREFIXES = ["/housekeeping", "/tasks", "/ai-assistant"];
const API_PREFIXES = [
  "/api/me",
  "/api/housekeeping/rooms",
  "/api/housekeeping/extras/today",
  "/api/housekeeping/schedule",
  "/api/housekeeping/report",
  "/api/tasks",
  "/api/checklists",
  "/api/ai/conversations",
];

let activeUserId = null;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("qf-") && key !== READ_CACHE && key !== STATIC_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "logout") {
    event.waitUntil(resetUser());
    return;
  }
  if (data.type === "user" && typeof data.id === "string" && data.id) {
    event.waitUntil(adoptUser(data.id));
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.method !== "GET") {
    if (self.navigator.onLine === false) {
      event.respondWith(new Response(JSON.stringify({ error: "OFFLINE" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }));
    }
    return;
  }

  const kind = kindFor(request, url.pathname);
  if (!kind) return;
  event.respondWith(kind === "static" ? staticFirst(request) : readThrough(request, kind, url.pathname));
});

function kindFor(request, pathname) {
  if (isStatic(pathname)) return "static";
  if (request.mode === "navigate" && isPage(pathname)) return "document";
  if (request.headers.get("RSC") === "1" && isPage(pathname)) return "rsc";
  if (request.headers.get("Accept")?.includes("text/html") && isPage(pathname)) return "document";
  if (isReadApi(pathname)) return "api";
  return null;
}

function isPage(pathname) {
  return PAGE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function isReadApi(pathname) {
  return API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function isStatic(pathname) {
  return pathname.startsWith("/_next/static/") || pathname.startsWith("/icons/") || pathname === "/logo-icon.png";
}

function cacheKey(request, kind) {
  const url = new URL(request.url);
  url.searchParams.set("__qf", kind);
  return new Request(url.toString());
}

async function staticFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const key = cacheKey(request, "static");
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") await cache.put(key, response.clone());
  return response;
}

async function readThrough(request, kind, pathname) {
  const cache = await caches.open(READ_CACHE);
  const key = cacheKey(request, kind);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic" && !response.redirected) {
      if (pathname === "/api/me") await rememberUser(response);
      try {
        const fresh = await caches.open(READ_CACHE);
        await fresh.put(key, response.clone());
      } catch { /* The network response is still returned when the cache cannot be updated. */ }
    }
    return response;
  } catch {
    const cached = await cache.match(key);
    if (cached) return cached;
    const body = kind === "api" ? JSON.stringify({ error: "OFFLINE" }) : "Offline";
    const type = kind === "api" ? "application/json" : "text/plain";
    return new Response(body, { status: 503, headers: { "Content-Type": type } });
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("qf-offline", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("meta");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function knownUser() {
  if (activeUserId) return activeUserId;
  try {
    const db = await openDb();
    activeUserId = await new Promise((resolve) => {
      const tx = db.transaction("meta", "readonly");
      const get = tx.objectStore("meta").get("userId");
      get.onsuccess = () => resolve(typeof get.result === "string" ? get.result : null);
      get.onerror = () => resolve(null);
    });
  } catch {
    activeUserId = null;
  }
  return activeUserId;
}

async function writeUserId(id) {
  const db = await openDb();
  await new Promise((resolve) => {
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put(id, "userId");
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function rememberUser(response) {
  try {
    const data = await response.clone().json();
    if (typeof data?.id === "string" && data.id) await adoptUser(data.id);
  } catch { /* A non-JSON profile response is not used for the cache owner. */ }
}

async function adoptUser(id) {
  const previous = await knownUser();
  if (previous && previous !== id) await caches.delete(READ_CACHE);
  activeUserId = id;
  try { await writeUserId(id); } catch { /* The window still clears this cache on logout. */ }
}

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const title = typeof payload.title === "string" && payload.title ? payload.title : "QualityFriend";
  const body = typeof payload.body === "string" ? payload.body : "";
  const url = typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : "/dashboard";
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data && typeof event.notification.data.url === "string" ? event.notification.data.url : "/dashboard";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((windowClient) => "focus" in windowClient);
    if (open) {
      await open.focus();
      if ("navigate" in open) await open.navigate(url);
      return;
    }
    await self.clients.openWindow(url);
  })());
});

async function resetUser() {
  activeUserId = null;
  await caches.delete(READ_CACHE);
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").delete("userId");
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* Cache deletion above is the part that removes hotel data. */ }
}
