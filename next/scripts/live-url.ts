/** Resolve read-only checks within a root or reverse-proxy-mounted app. */
export function liveAppUrl(origin: string, path = ''): URL {
  const base = new URL(origin);
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('OBSERVER_URL must use HTTP or HTTPS');
  base.hash = ''; base.search = '';
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return new URL(path.replace(/^\/+/, ''), base);
}
