// Agenda Familiar: guarda la app para que abra rápido y sin señal, y muestra las notificaciones.
const CACHE = "agenda-v3";
const SHELL = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];

// Notificaciones (Firebase Cloud Messaging)
try {
  importScripts(
    "https://www.gstatic.com/firebasejs/11.0.2/firebase-app-compat.js",
    "https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging-compat.js"
  );
  firebase.initializeApp({
    apiKey: "AIzaSyDkTziSY8jWRrgWO-575-xOjEHETN-CcZ0",
    authDomain: "agenda-familiar-ec90d.firebaseapp.com",
    projectId: "agenda-familiar-ec90d",
    storageBucket: "agenda-familiar-ec90d.firebasestorage.app",
    messagingSenderId: "379690511362",
    appId: "1:379690511362:web:db7aa09873b4fbbf670b1b"
  });
  firebase.messaging();
} catch (e) { /* sin señal al instalar: se reintenta en la próxima actualización */ }

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if(req.method !== "GET") return;
  const url = new URL(req.url);
  if(url.origin !== location.origin) return; // Firebase y fuentes van directo
  // Primero la red (para recibir actualizaciones), si no hay señal, lo guardado
  e.respondWith(
    fetch(req).then(res => {
      if(res.ok){ const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match("index.html")))
  );
});
