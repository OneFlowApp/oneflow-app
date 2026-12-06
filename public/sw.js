/*
 * One Flow app shell cache.
 *
 * Opening the app used to wait about 1.6s for Netlify (served from overseas) before anything
 * appeared. Now the app's page is kept on the phone and shown straight away, while the latest
 * version is fetched quietly in the background for the next open (or the next tap to a new
 * screen, see main.tsx). Code files are kept too, so an older page always has its own files.
 *
 * Only this site's own page and /assets/ files are handled. Supabase, Yoco and everything else
 * go straight to the network as before.
 *
 * Kill switch: replace this file with one that calls self.registration.unregister().
 */

const SHELL_CACHE = "oneflow-shell-v1";
const ASSET_CACHE = "oneflow-assets-v1";
const SHELL_KEY = "/";
const MAX_ASSETS = 400;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
      for (const name of await caches.keys()) {
        if (!keep.has(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

function isHtml(response) {
  return (response.headers.get("content-type") || "").includes("text/html");
}

async function notifyClients(message) {
  const all = await self.clients.matchAll({ type: "window" });
  for (const client of all) client.postMessage(message);
}

/** Fetch the latest page and store it. Tells open screens if it changed. */
async function refreshShell(url) {
  // A plain URL, not the browser's navigation request (that one can't take extra options).
  const response = await fetch(url || SHELL_KEY, { cache: "no-store", credentials: "same-origin" });
  if (!response.ok || !isHtml(response)) return response;
  const cache = await caches.open(SHELL_CACHE);
  const previous = await cache.match(SHELL_KEY);
  const fresh = await response.clone().text();
  await cache.put(SHELL_KEY, response.clone());
  if (previous) {
    const old = await previous.text();
    if (old !== fresh) await notifyClients("oneflow:new-version");
  }
  return response;
}

async function handleNavigation(event) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(SHELL_KEY);
  const network = refreshShell(event.request.url);
  if (cached) {
    event.waitUntil(network.catch(() => undefined));
    return cached;
  }
  try {
    return await network;
  } catch (err) {
    const fallback = await cache.match(SHELL_KEY);
    if (fallback) return fallback;
    throw err;
  }
}

async function trimAssets(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSETS; i++) await cache.delete(keys[i]);
}

async function handleAsset(event) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.ok && !isHtml(response)) {
    event.waitUntil(cache.put(event.request, response.clone()).then(() => trimAssets(cache)));
    return response;
  }
  if (isHtml(response)) {
    // The file belongs to an old version and is gone. Get the new page ready, then fail
    // cleanly so the app reloads itself onto the new version.
    await refreshShell().catch(() => undefined);
    return new Response("Not found", { status: 404, statusText: "Not Found" });
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/.netlify/")) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event));
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(handleAsset(event));
  }
});
