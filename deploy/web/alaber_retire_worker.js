self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (['flutter-app-cache','flutter-temp-cache','flutter-app-manifest'].includes(name)) await caches.delete(name);
  }
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({type:'window'})) {
    if (client.url.startsWith(self.registration.scope)) await client.navigate(client.url);
  }
})()));
