const version='ac-monitor-shell-3';
const shell=['./','./index.html','./style.css','./app.js','./config.js','./manifest.webmanifest','./icon.svg','./icon-192.png','./icon-512.png'];
self.addEventListener('install',event=>event.waitUntil(caches.open(version).then(cache=>cache.addAll(shell))));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>
  Promise.all(keys.filter(key=>key.startsWith('ac-monitor-shell-')&&key!==version).map(key=>caches.delete(key))))));
self.addEventListener('fetch',event=>{
  const r=event.request;
  const url=new URL(r.url);
  if(r.method!=='GET'||url.origin!==self.location.origin||url.search||
    !shell.includes('./'+url.pathname.slice(new URL(self.registration.scope).pathname.length))) return;
  event.respondWith(fetch(r).catch(()=>caches.open(version).then(cache=>cache.match(r))));
});
