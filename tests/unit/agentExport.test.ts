import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import {
  absolutizeMarkdownLinks,
  buildAgentExportMarkdown,
  demoteHeadings,
  markdownPathTarget,
  writeAgentExport,
  type AgentExportSession,
} from '../../src/main/output/AgentExport';

const folder = resolve('/data/MarkuprX/session-a');

function session(overrides: Partial<AgentExportSession> = {}): AgentExportSession {
  return {
    id: 'a',
    sourceName: 'Level 2',
    startTime: Date.UTC(2026, 11, 13, 9, 0, 0),
    endTime: Date.UTC(2026, 11, 13, 9, 1, 5),
    status: 'To triage',
    folder,
    reportPath: join(folder, 'feedback-report.md'),
    markdown: '# Report\n\n## Item 1\n\n![Jump](./screenshots/fb-001.png)\n',
    screenshots: [join(folder, 'screenshots', 'fb-001.png')],
    ...overrides,
  };
}

describe('AgentExport', () => {
  it('rewrites relative links to absolute paths and leaves the others', () => {
    const md = [
      '![a](./screenshots/fb-001.png)',
      '[b](screenshots/my%20shot.png "title")',
      '[web](https://example.com/x.png)',
      '[anchor](#item-1)',
      '```',
      '![code](./screenshots/raw.png)',
      '```',
    ].join('\n');
    const out = absolutizeMarkdownLinks(md, folder);
    const shot = join(folder, 'screenshots', 'fb-001.png').replace(/\\/g, '/');
    expect(out).toContain(`![a](${shot})`);
    expect(out).toContain(`[b](<${join(folder, 'screenshots', 'my shot.png').replace(/\\/g, '/')}> "title")`);
    expect(out).toContain('[web](https://example.com/x.png)');
    expect(out).toContain('[anchor](#item-1)');
    expect(out).toContain('![code](./screenshots/raw.png)');
  });

  it('demotes headings outside code blocks only', () => {
    expect(demoteHeadings('# A\n##### B\n```\n# kept\n```\n#hashtag', 2))
      .toBe('### A\n###### B\n```\n# kept\n```\n#hashtag');
  });

  it('wraps paths with spaces in angle brackets', () => {
    expect(markdownPathTarget('/a b/c.png')).toBe('</a b/c.png>');
    expect(markdownPathTarget('C:\\x\\c.png')).toBe('C:/x/c.png');
  });

  it('gathers several sessions in one document', () => {
    const md = buildAgentExportMarkdown([
      session(),
      session({ id: 'b', sourceName: 'Menu', markdown: null, screenshots: [] }),
    ], new Date(Date.UTC(2026, 11, 13, 10)));
    expect(md).toContain('# Feedback sessions for an agent');
    expect(md).toContain('2 sessions');
    expect(md).toContain('## Session 1: Level 2');
    expect(md).toContain('### Report');
    expect(md).toContain('#### Item 1');
    expect(md).toContain(`![Jump](${join(folder, 'screenshots', 'fb-001.png').replace(/\\/g, '/')})`);
    expect(md).toContain('- Status: To triage');
    expect(md).toContain('1 min 5 s');
    expect(md).toContain('## Session 2: Menu');
    expect(md).toContain('_This session has no report file._');
    expect(md).toContain('### Screenshots of session 1');
  });

  it('writes the file under exports/', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-export-'));
    try {
      const path = await writeAgentExport(dir, [session()], new Date(Date.UTC(2026, 11, 13, 10)));
      expect(path).toBe(join(dir, 'exports', 'agent-export-2026-12-13T10-00-00-000Z.md'));
      expect(await readFile(path, 'utf-8')).toContain('## Session 1: Level 2');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
