/**
 * Converts an absolute local path (POSIX or Windows) into a file:// URL that
 * an <img> can load. Each path segment is percent-encoded.
 */
export function localPathToFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const encoded = normalized
    .split('/')
    .map((segment, index) => (index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/');
  return normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}
