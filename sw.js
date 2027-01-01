'use strict';

var CACHE_NAME = 'ca-final-crack-it-v3';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './shield.css',
  './fonts.css',
  './theme-init.js',
  './data.js',
  './app.js',
  './shield.js',
  './favicon.svg',
  './manifest.webmanifest',
  './report.css',
  './weightage-report.css',
  './shield-report.css',
  './fonts/inter-var.woff2',
  './fonts/plus-jakarta-sans-var.woff2',
  './fonts/jetbrains-mono-var.woff2',
  './assets/backdrop-dark.jpg',
  './assets/backdrop-light.jpg',
  './assets/icon-192.png',
  './assets/icon-512.png',
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(ASSETS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; }).map(function (k) {
          return caches.delete(k);
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') !== -1) return;

  event.respondWith(
    caches.match(req).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      });
    })
  );
});
