// 電波がなくても開けるようにするファイル（12/25）。つながるときは新しい画面を、だめなときは前にそろえた画面を使う
// 新しい index.html を受け取ったら、それが使うファイルを全部そろえてから控えを入れ替える（新旧が混ざって動かなくなるのを防ぐ）
// 版番号（?v=…）は index.html だけ変えればよい。このファイルを直す必要はない
const C = 'keiba-v1', HOME = new URL('./', location.href).href, WAIT = 2500;
const plainGet = url => fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined }); // ブラウザの古い控えを使わず、新しいか確かめる
async function keepShell(res){
  const c = await caches.open(C), html = await res.clone().text(), old = await c.match(HOME);
  if (old && await old.text() === html) return;
  const files = [...html.matchAll(/<(?:link|script)\b[^>]*?\b(?:href|src)="([^"]+)"/g)].map(m => new URL(m[1], HOME).href).filter(u => u.startsWith(HOME));
  const got = await Promise.all(files.map(async u => { const r = await plainGet(u); if (!r.ok) throw new Error(u); return [u, r]; })); // 1つでも取れなければ、前の控えのまま
  for (const [u, r] of got) await c.put(u, r);
  await c.put(HOME, res.clone());
  for (const k of await c.keys()) if (k.url.startsWith(HOME) && k.url !== HOME && !files.includes(k.url)) await c.delete(k);
}
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(plainGet(HOME).then(r => { if (!r.ok) throw new Error(r.status); return keepShell(r); })); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('keiba-') && x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
// 画面：先に新しいものを取りに行き、だめか 2.5 秒待っても来なければ控えを使う
async function page(net){
  const old = await (await caches.open(C)).match(HOME);
  if (!old) return net;
  return Promise.race([net.then(r => r.ok ? r : old), new Promise(ok => setTimeout(ok, WAIT, old))]).catch(() => old);
}
// 部品（色・動き・アイコン）：控えがあればすぐ使い、裏で新しくしておく。版番号が変わった部品は控えにないので、その場で取りに行く
async function part(url, wait){
  const c = await caches.open(C), old = await c.match(url), net = plainGet(url);
  if (!old) return net;
  wait(net.then(r => r.ok && c.put(url, r)).catch(() => {})); return old;
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), font = /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (e.request.method !== 'GET') return;
  if (font) return e.respondWith((async () => { // 文字の形は変わらないので、一度使った分は控えから
    const c = await caches.open(C), old = await c.match(u.href); if (old) return old;
    const r = await fetch(u.href, { mode: 'cors', credentials: 'omit' }); if (r.ok) await c.put(u.href, r.clone()); return r;
  })());
  if (!u.href.startsWith(HOME)) return; // 記録の通信（GitHub）には触らない
  if (e.request.mode !== 'navigate'){ const all = []; const r = part(u.href, x => all.push(x)); e.respondWith(r); e.waitUntil(r.then(() => Promise.all(all)).catch(() => {})); return; }
  const net = plainGet(HOME);
  e.waitUntil(net.then(r => r.ok && keepShell(r.clone())).catch(() => {}));
  e.respondWith(page(net.then(r => r.clone())));
});
