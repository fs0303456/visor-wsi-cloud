export const loginUrl = () => `/auth/login?next=${encodeURIComponent(location.pathname + location.search)}`;

export function catalogReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\\x00-\x1f\x7f]/.test(value)) return '/';
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && (url.pathname === '/' || /^\/folders\/[a-f0-9-]{36}\/?$/.test(url.pathname)) ? url.pathname + url.search : '/';
  } catch { return '/'; }
}
