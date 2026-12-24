'use strict';

const CACHE_PREFIX = 'gomoku-lite-';
const CACHE_NAME = CACHE_PREFIX + 'v3';

const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './src/engine.js',
  './src/features.js',
  './src/model.js',
  './src/model-data.js',
  './src/ai.js',
  './src/game.js',
  './src/ai-client.js',
  './src/ai-worker.js',
  './src/board-view.js',
  './src/app.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;

  // 网络优先并写回缓存，离线或弱网失败时回退缓存，避免新旧 HTML/JS 混用。
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          const key = request.mode === 'navigate' ? './index.html' : request;
          caches.open(CACHE_NAME).then((cache) => cache.put(key, copy));
        }
        return response;
      })
      .catch(() => {
        if (request.mode === 'navigate') {
          return caches.match('./index.html').then((hit) => hit || caches.match(request));
        }
        return caches.match(request);
      }),
  );
});
