"use strict";
const serviceWorker = self;
const CACHE_NAME = "wallet-money-tracker-v78";
const APP_FILES = [
    "./",
    "./index.html",
    "./manifest.json",
    "./css/app.css",
    "./js/domain.js",
    "./js/storage.js",
    "./js/view.js",
    "./js/movement-form.js",
    "./js/ui-controller.js",
    "./js/reconciliation-controller.js",
    "./js/transaction-controller.js",
    "./js/partition-management-controller.js",
    "./js/history-navigation-controller.js",
    "./js/ledger-query-controller.js",
    "./js/app.js",
    "./icons/icon.svg",
    "./icons/icon-192.png",
    "./icons/icon-512.png"
];
serviceWorker.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES.map(file => new Request(file, { cache: "reload" })))).then(() => serviceWorker.skipWaiting()));
});
serviceWorker.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => serviceWorker.clients.claim()));
});
serviceWorker.addEventListener("fetch", event => {
    if (event.request.method !== "GET" || new URL(event.request.url).origin !== serviceWorker.location.origin)
        return;
    // Network first so an installed app receives fixes; the cached copy serves offline or slow connections.
    event.respondWith(fetch(event.request, { cache: "no-cache", signal: AbortSignal.timeout(3000) }).then(response => {
        if (!response.ok)
            return caches.match(event.request).then(cached => cached || response);
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        return response;
    }).catch(() => caches.match(event.request).then(cached => cached || Response.error())));
});
