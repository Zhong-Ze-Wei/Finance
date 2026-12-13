/** Public reverse-proxy mount, configured by the operator, never request headers. */
export function publicBasePath(value = ''): string {
  if (value === '' || value === '/') return '';
  if (value.length > 200 || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(value)) {
    throw new Error('PUBLIC_BASE_PATH must be an absolute path such as /finance, without an origin, query or fragment');
  }
  return value.replace(/\/$/, '');
}
