/* Keeps the app opening when the venue wifi drops. Scans themselves are queued by Firestore. */
var CACHE = 'pnn-scanner-v19';
var SHELL = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'store-demo.js', 'store-firebase.js', 'vendor/jsQR.js', 'manifest.webmanifest','game.html'];
var FB = ['firebase-app.js', 'firebase-firestore.js', 'firebase-auth.js'].map(function (f) { return 'https://www.gstatic.com/firebasejs/10.14.1/' + f; });
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL).then(function () { return Promise.all(FB.map(function (u) { return c.add(u).catch(function () {}); })); });
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  var mine = u.origin === location.origin, fb = u.href.indexOf('https://www.gstatic.com/firebasejs/') === 0;
  if (!mine && !fb) return; // Firestore traffic itself is never touched
  // Network first so updates show up; the saved copy when the network is down or too slow.
  var net = Promise.race([fetch(e.request), new Promise(function (_, rej) { setTimeout(function () { rej(new Error('slow')); }, 4000); })]);
  e.respondWith(net.then(function (r) {
    if (r && r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
    return r;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: true }).then(function (m) { return m || caches.match('index.html'); }); }));
});
