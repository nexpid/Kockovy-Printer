'use strict';

const CACHE_NAME = 'cat-printer-pwa-v11';
const CORE_ASSETS = [
    './',
    './index.html',
    './main.css',
    './manifest.json',
    './icon.svg',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './icons/icon-512-maskable.png',
    './icons/text-left.svg',
    './icons/text-center.svg',
    './icons/text-right.svg',
    './polyfill.js',
    './i18n-ext.js',
    './i18n.js',
    './image.js',
    './audio.js',
    './webbluetooth.js',
    './accessibility.js',
    './main.js',
    './about.html',
    './jslicense.html',
    './lang/list.json',
    './lang/cs-CZ.json',
    './lang/en-US.json'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(CORE_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.endsWith('/~every.js')) return;

    // Network-first with HTTP cache revalidation so Android Chrome updates apply immediately
    event.respondWith(
        fetch(req, { cache: 'no-cache' })
            .then((res) => {
                if (res && res.status === 200 && res.type === 'basic') {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
                }
                return res;
            })
            .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
    );
});
