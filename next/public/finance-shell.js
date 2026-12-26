/* Only the public landing document and its fingerprinted entry files belong in this cache. */
const scope = new URL(self.registration.scope);
const cacheName = `finance-public-shell:${scope.pathname}`;
const maxAge = 24 * 60 * 60 * 1000;
const checkInterval = 30_000;
const warmRetryDelay = 400;
const onlineRequest = { credentials: 'omit', redirect: 'error', cache: 'no-store' };
let refreshing;

function isEntryPath(url) {
  if (url.origin !== scope.origin || url.search || url.hash || !url.pathname.startsWith(scope.pathname)) return false;
  return /^assets\/[\w.-]+-[\w-]{8}\.(js|css)$/.test(url.pathname.slice(scope.pathname.length));
}

function entryAssets(html) {
  return [...new Set(Array.from(html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"[^>]*>/g), ([, path]) => {
    const url = new URL(path, scope);
    return isEntryPath(url) ? url.href : null;
  }).filter(Boolean))];
}

function markedPublic(html) {
  return html.includes('<meta name="finance-shell" content="public"');
}

function hasEntryAssets(assets) {
  return assets.some(url => url.endsWith('.js')) && assets.some(url => url.endsWith('.css'));
}

function validAsset(response, url) {
  const mime = response?.headers.get('Content-Type') ?? '';
  return Boolean(response?.ok && (url.endsWith('.css') ? mime.startsWith('text/css') : mime.includes('javascript')));
}

async function shellIsComplete(cache, assets) {
  if (!hasEntryAssets(assets)) return false;
  const matches = await Promise.all(assets.map(url => cache.match(url)));
  return matches.every((response, index) => validAsset(response, assets[index]));
}

function age(response) {
  const dated = Date.parse(response?.headers.get('Date') ?? '');
  return Number.isFinite(dated) ? Math.max(0, Date.now() - dated) : Infinity;
}

async function refreshShell(force) {
  const cache = await caches.open(cacheName);
  const previous = await cache.match(scope.href);
  const oldAssets = previous ? entryAssets(await previous.text().catch(() => '')) : [];
  if (!force && age(previous) < checkInterval && await shellIsComplete(cache, oldAssets)) return;
  const shell = await fetch(scope.href, { ...onlineRequest, priority: 'low' });
  if (shell.status >= 500) throw new Error('Public entry is temporarily unavailable');
  if (!shell.ok || !shell.headers.get('Content-Type')?.startsWith('text/html')) return;
  const html = await shell.clone().text();
  if (!markedPublic(html)) {
    // A deployment without shell caching is also a valid rollback.
    await cache.delete(scope.href);
    return;
  }
  const assets = entryAssets(html);
  if (!hasEntryAssets(assets)) return;
  const warmed = await Promise.allSettled(assets.map(async url => {
    if (validAsset(await cache.match(url), url)) return;
    const asset = await fetch(url, { ...onlineRequest, cache: previous ? 'reload' : 'force-cache', priority: 'low' });
    if (!validAsset(asset, url)) throw new Error('Public entry asset is unavailable');
    await cache.put(url, asset);
  }));
  if (warmed.some(result => result.status === 'rejected')) throw new Error('Public entry files could not be cached');
  const previouslyCached = new Set(oldAssets);
  await cache.put(scope.href, shell);
  if (!previous || assets.some(url => !previouslyCached.has(url)) || previouslyCached.size !== assets.length) {
    const keep = new Set([scope.href, ...assets, ...previouslyCached]);
    await Promise.all((await cache.keys()).filter(key => !keep.has(key.url)).map(key => cache.delete(key)));
  }
}

function refresh(force = false) {
  refreshing ??= refreshShell(force).catch(async () => {
    await new Promise(resolve => setTimeout(resolve, warmRetryDelay));
    await refreshShell(force);
  }).catch(() => {}).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function reusableShell() {
  const cache = await caches.open(cacheName);
  const shell = await cache.match(scope.href);
  if (!shell?.ok || age(shell) >= maxAge) return;
  const html = await shell.clone().text();
  if (markedPublic(html) && await shellIsComplete(cache, entryAssets(html))) return shell;
}

self.addEventListener('install', event => {
  event.waitUntil(refresh().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('Range')) return;
  const url = new URL(request.url);
  const landing = url.origin === scope.origin && url.pathname === scope.pathname && ['', '?view=home'].includes(url.search);
  if (request.mode === 'navigate' && landing) {
    if (['reload', 'no-cache', 'no-store'].includes(request.cache)) {
      event.waitUntil(Promise.resolve(refreshing).then(() => refresh(true)));
      return;
    }
    const cached = reusableShell().catch(() => undefined);
    event.respondWith(cached.then(shell => shell ?? fetch(request)));
    event.waitUntil(cached.then(() => refresh()));
  } else if (isEntryPath(url)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(request.url)).catch(() => undefined)
      .then(asset => asset ?? fetch(request)));
  }
});

self.addEventListener('message', event => {
  if (event.data === 'finance-push-capability') event.ports[0]?.postMessage('finance-push-v1');
});

// Only fixed, local destinations are valid. No portfolio data or endpoint goes into the cache.
self.addEventListener('push', event => {
  let test = false;
  try { test = event.data?.json()?.test === true; } catch { /* still show a visible, private notification */ }
  event.waitUntil(self.registration.showNotification(test ? '持仓观察 · 连接测试' : '持仓观察', {
    body: test ? '本机可以接收通知了。请回到应用选择要接收的提醒。' : '有一条新通知，轻点查看触发记录。',
    icon: new URL('holdings-192.png', scope).href,
    data: { test },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(scope.href);
  target.searchParams.set('notifications', event.notification.data?.test ? 'channels' : 'records');
  event.waitUntil(self.clients.openWindow(target.href));
});
