// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderReportMarkdown, resolveReportImage } from '../../src/renderer/workspace/reportMarkdown';

describe('resolveReportImage', () => {
  it('resolves relative screenshots against the session folder', () => {
    expect(resolveReportImage('./screenshots/shot%201.png', '/out/session-1/')).toBe(
      'file:///out/session-1/screenshots/shot%201.png',
    );
  });

  it('turns absolute Windows paths into file URLs', () => {
    expect(resolveReportImage('C:\\Users\\qa\\shot.png', '/ignored')).toMatch(/^file:\/\/\/C:\/Users\/qa\/shot\.png$/);
  });

  it('leaves URLs with a scheme untouched', () => {
    expect(resolveReportImage('https://example.com/a.png', '/out')).toBe('https://example.com/a.png');
  });
});

describe('renderReportMarkdown', () => {
  it('renders headings, lists and screenshots from the session folder', () => {
    const html = renderReportMarkdown('# Report\n\n- one\n- two\n\n![Shot](screenshots/a.png)', '/out/s1');
    expect(html).toContain('<h1>Report</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('src="file:///out/s1/screenshots/a.png"');
    expect(html).toContain('loading="lazy"');
  });

  it('strips scripts, event handlers and javascript: links', () => {
    const html = renderReportMarkdown(
      '<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n\n[bad](javascript:alert(1))',
      '/out/s1',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
  });

  it('drops remote images and opens web links outside the app', () => {
    const html = renderReportMarkdown('![remote](https://tracker.example/p.png)\n\n[docs](https://example.com)', '/out');
    expect(html).not.toContain('tracker.example');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
