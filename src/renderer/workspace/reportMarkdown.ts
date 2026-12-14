import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { localPathToFileUrl } from './fileUrl';

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Resolves an image path written in the report against the session folder.
 * Absolute paths and URLs other than file: are left to the sanitizer.
 */
export function resolveReportImage(src: string, folder: string): string {
  const value = src.trim();
  if (!value) return value;
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('\\\\')) {
    return localPathToFileUrl(value);
  }
  if (URL_SCHEME.test(value)) return value;
  let relative = value.replace(/\\/g, '/');
  try {
    relative = decodeURI(relative);
  } catch {
    // Keep the path as written when it is not valid percent-encoding.
  }
  relative = relative.replace(/^\.\//, '');
  const base = folder.replace(/[\\/]+$/, '');
  return localPathToFileUrl(`${base}/${relative}`);
}

/**
 * Turns the Markdown of a report into sanitized HTML: images point at the
 * session folder, links open in the browser, and no script or handler stays.
 */
export function renderReportMarkdown(markdown: string, folder: string): string {
  const html = marked.parse(markdown, { async: false, gfm: true, breaks: false });
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|file:|#|[^a-z]|[a-z0-9+.-]+(?:[^a-z0-9+.:-]|$))/i,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  });
  if (!fragment) return '';

  for (const image of Array.from(fragment.querySelectorAll('img'))) {
    const src = image.getAttribute('src');
    if (src === null) continue;
    const resolved = resolveReportImage(src, folder);
    if (resolved.startsWith('file:') || resolved.startsWith('data:image/')) {
      image.setAttribute('src', resolved);
      image.setAttribute('loading', 'lazy');
    } else {
      image.remove();
    }
  }

  for (const link of Array.from(fragment.querySelectorAll('a'))) {
    const href = link.getAttribute('href') ?? '';
    if (/^https?:/i.test(href)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else if (!href.startsWith('#')) {
      link.removeAttribute('href');
    }
  }

  const container = document.createElement('div');
  container.appendChild(fragment);
  return container.innerHTML;
}
