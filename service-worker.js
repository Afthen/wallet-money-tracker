"use strict";
const serviceWorker = self;
const CACHE_NAME = "wallet-money-tracker-v53";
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
    "./js/app.js",
    "./icons/icon.svg",
    "./icons/icon-192.png",
    "./icons/icon-512.png",
    "./design/round-1/choice-1.html",
    "./design/round-1/choice-2.html",
    "./design/round-1/choice-3.html",
    "./design/round-1/choice-4.html"
];
serviceWorker.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)).then(() => serviceWorker.skipWaiting()));
});
serviceWorker.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => serviceWorker.clients.claim()));
});
serviceWorker.addEventListener("fetch", event => {
    if (event.request.method !== "GET" || new URL(event.request.url).origin !== serviceWorker.location.origin)
        return;
    event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
        if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
    })));
});
