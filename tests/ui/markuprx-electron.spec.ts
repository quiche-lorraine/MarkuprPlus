import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import axe from 'axe-core';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { utils as playwrightCoreUtils } from 'playwright-core/lib/coreBundle';
import sharp from 'sharp';
import {
  createElectronHarnessEnvironment,
  type ElectronHarnessEnvironment,
} from '../fixtures/electronHarness';

const applicationRoot = resolve(import.meta.dirname, '../..');
const publicScreenshotRoot = join(applicationRoot, 'docs', 'images', 'qa-assistant');
const publicScreenshotProofRoot = join(
  applicationRoot,
  'test-results',
  'playwright',
  'public-screenshot-captures',
);
const publicScreenshotNames = [
  'settings.png',
  'session-history.png',
  'keyboard-shortcuts.png',
  'review-editor.png',
  'onboarding.png',
] as const;
const updatePublicScreenshots = process.env.QA_ASSISTANT_UPDATE_PUBLIC_SCREENSHOTS === '1';
// The README screenshots are captured on Linux inside the pinned Playwright
// container that CI uses, so local and CI renders share the same fonts.
const publicScreenshotPlatform: NodeJS.Platform = 'linux';
// Runners can rasterize the same Electron surface with small antialiasing
// differences. Structural layout/a11y assertions remain exact.
const PUBLIC_SCREENSHOT_MAX_DIFF_PIXEL_RATIO = 0.01;

/** The HUD names the platform's annotation modifier: ⌘ on macOS, Ctrl elsewhere. */
function annotationHoldPattern(): RegExp {
  return process.platform === 'darwin' ? /Hold ⌘ and drag to mark/ : /Hold Ctrl and drag to mark/;
}

function pinPublicScreenshotEnvironment(harness: ElectronHarnessEnvironment): void {
  Object.assign(harness.env, {
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TZ: 'UTC',
  });
}

interface InputSequence {
  next(options?: {
    modifierDown?: boolean;
    primaryDown?: boolean;
    cursor?: { x: number; y: number };
  }): Promise<void>;
}

async function launchApplication(
  harness: ElectronHarnessEnvironment,
): Promise<{ application: ElectronApplication; mainWindow: Page }> {
  const application = await electron.launch({
    args: [applicationRoot, `--user-data-dir=${harness.userDataDir}`],
    env: harness.env,
  });
  const record = (source: string, value: unknown) => {
    harness.logs.push(`[${source}] ${String(value).trimEnd()}`);
    if (harness.logs.length > 1_000) harness.logs.shift();
  };
  const process = application.process();
  process.stdout?.on('data', (chunk) => record('main:stdout', chunk));
  process.stderr?.on('data', (chunk) => record('main:stderr', chunk));
  const wireRendererLogs = (page: Page) => {
    page.on('console', (message) => record(`renderer:${message.type()}`, message.text()));
    page.on('pageerror', (error) => record('renderer:pageerror', error.stack || error.message));
  };
  application.on('window', wireRendererLogs);
  const mainWindow = await application.firstWindow();
  wireRendererLogs(mainWindow);
  return { application, mainWindow };
}

// Settings, Session History, Keyboard Shortcuts and the first-run onboarding
// live in the workspace window, not in the capture popover.
function isWorkspacePage(page: Page): boolean {
  return page.url().includes('window=workspace');
}

async function openWorkspaceSurface(
  application: ElectronApplication,
  trigger: () => Promise<unknown>,
): Promise<Page> {
  const existing = application.windows().find(isWorkspacePage);
  const opened = existing
    ? null
    : application.waitForEvent('window', { predicate: isWorkspacePage, timeout: 15_000 });
  await trigger();
  const workspace = existing ?? await opened!;
  await workspace.waitForLoadState('domcontentloaded');
  return workspace;
}

async function waitForWorkspaceWindow(application: ElectronApplication): Promise<Page> {
  return openWorkspaceSurface(application, async () => {});
}

async function showWorkspaceView(
  workspace: Page,
  label: 'Sessions' | 'History' | 'Settings' | 'Shortcuts',
): Promise<void> {
  await workspace.getByRole('navigation', { name: 'Workspace' })
    .getByRole('button', { name: label, exact: true })
    .click();
}

// The popover only offers "Open Workspace"; Settings and History are reached
// through the workspace rail.
async function openWorkspaceView(
  application: ElectronApplication,
  popover: Page,
  label: 'Sessions' | 'History' | 'Settings' | 'Shortcuts',
): Promise<Page> {
  const workspace = await openWorkspaceSurface(
    application,
    () => popover.getByRole('button', { name: 'Open Workspace' }).click(),
  );
  await showWorkspaceView(workspace, label);
  return workspace;
}

// The idle popover hides when another window takes focus; bring it back.
async function showPopover(application: ElectronApplication, popover: Page): Promise<void> {
  await application.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows()
      .find((candidate) => candidate.webContents.getURL() === url)
      ?.show();
  }, popover.url());
  await popover.bringToFront();
}

async function viewportSize(page: Page): Promise<{ width: number; height: number }> {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

async function visibleAccessibleCopy(page: Page): Promise<string> {
  return page.evaluate(() => {
    const attributes = [
      'aria-label',
      'aria-description',
      'title',
      'alt',
      'placeholder',
    ];
    const accessibilityCopy = Array.from(document.querySelectorAll<HTMLElement>('*'))
      .filter((element) => {
        const style = getComputedStyle(element);
        return element.getClientRects().length > 0
          && style.display !== 'none'
          && style.visibility !== 'hidden';
      })
      .flatMap((element) => attributes
        .map((attribute) => element.getAttribute(attribute))
        .filter((value): value is string => Boolean(value)));
    return [document.title, document.body.innerText, ...accessibilityCopy].join('\n');
  });
}

async function expectNoLegacyBrandInVisibleCopy(page: Page): Promise<void> {
  const publicCopy = await visibleAccessibleCopy(page);
  expect(publicCopy).not.toContain('MarkuprX');
}

async function expectQaAssistantPublicCopy(page: Page): Promise<void> {
  const publicCopy = await visibleAccessibleCopy(page);
  expect(publicCopy).toContain('QA Assistant');
  expect(publicCopy).not.toContain('MarkuprX');
}

async function selectDeterministicWindow(
  application: ElectronApplication,
  mainWindow: Page,
): Promise<Page> {
  const startSession = mainWindow.getByRole('button', { name: /start session/i });
  let selector: Page | null = null;
  let selectorError: unknown = null;
  for (let attempt = 0; attempt < 3 && !selector; attempt += 1) {
    const selectorPromise = application.waitForEvent('window');
    await expect(startSession).toBeEnabled();
    await startSession.click();
    const candidate = await selectorPromise;
    try {
      await expect(candidate.getByRole('main', {
        name: 'Choose what QA Assistant should record',
      })).toBeVisible();
      selector = candidate;
    } catch (error) {
      if (!candidate.isClosed()) throw error;
      selectorError = error;
      try {
        await expect(startSession).toBeEnabled({ timeout: 10_000 });
      } catch {
        throw selectorError;
      }
    }
  }
  if (!selector) throw selectorError;
  const windowMode = selector.getByRole('button', { name: /Window/ });
  if (await windowMode.getAttribute('aria-pressed') !== 'true') {
    await windowMode.click();
  }
  await expect(windowMode)
    .toHaveAttribute('aria-pressed', 'true');

  const isAnnotationPage = (page: Page) => page.url().includes('overlay=annotation');
  const annotationPromise = application.waitForEvent('window', { predicate: isAnnotationPage });
  await selector.mouse.click(120, 120).catch((error) => {
    // A successful selection intentionally destroys this window. Depending on
    // scheduling, Playwright can observe that before its synthetic mouseup.
    if (!selector.isClosed()) throw error;
  });
  let annotation = await annotationPromise;
  // The overlay of a session can be replaced by a new one for the same
  // session while recording starts. Follow the replacement; an overlay that
  // closes with none left open still fails below.
  const deadline = Date.now() + 15_000;
  while (annotation.isClosed() || !(await annotation.getByRole('main', {
    name: 'Live recording annotation layer',
  }).isVisible().catch(() => false))) {
    const open = application.windows().find((page) => isAnnotationPage(page) && !page.isClosed());
    if (open) annotation = open;
    if (Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await expect(annotation.getByRole('main', { name: 'Live recording annotation layer' }))
    .toBeVisible();
  await expect(mainWindow.getByRole('status', { name: 'Recording in progress' })).toBeVisible();
  return annotation;
}

function createInputSequence(mainWindow: Page): InputSequence {
  let sequence = 0;
  return {
    async next(options = {}) {
      sequence += 1;
      const result = await mainWindow.evaluate(async ({ sample }) => {
        if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
        return window.markuprx.e2e.injectInput(sample);
      }, {
        sample: {
          sequence,
          modifierDown: options.modifierDown ?? false,
          primaryDown: options.primaryDown ?? false,
          cursor: options.cursor ?? { x: 240, y: 220 },
          capturedAt: Date.now(),
        },
      });
      expect(result).toEqual({ success: true });
    },
  };
}

async function diagnostics(mainWindow: Page): Promise<{
  state: string;
  markedIssueCount: number;
  pendingMarkedIssue: boolean;
}> {
  return mainWindow.evaluate(async () => {
    if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
    return window.markuprx.e2e.getDiagnostics();
  });
}

async function drawStroke(
  annotation: Page,
  start: { x: number; y: number } = { x: 180, y: 180 },
  end: { x: number; y: number } = { x: 360, y: 220 },
): Promise<void> {
  await annotation.mouse.move(start.x, start.y);
  await annotation.mouse.down();
  await annotation.mouse.move((start.x + end.x) / 2, end.y + 40, { steps: 8 });
  await annotation.mouse.move(end.x, end.y, { steps: 8 });
  await annotation.mouse.up();
}

async function cancelActiveSession(mainWindow: Page): Promise<void> {
  const result = await mainWindow.evaluate(() => window.markuprx.session.cancel());
  expect(result).toEqual({ success: true });
  await expect.poll(async () => (await diagnostics(mainWindow)).state).toBe('idle');
  await expect(mainWindow.getByRole('button', { name: /start session/i })).toBeVisible();
}

async function drawAndCommitIssue(options: {
  annotation: Page;
  mainWindow: Page;
  input: InputSequence;
  ordinal: number;
  tool: 'Pen' | 'Circle' | 'Highlight';
  color: string;
  comment: string;
}): Promise<void> {
  const { annotation, mainWindow, input, ordinal, tool, color, comment } = options;
  await input.next({ modifierDown: true });

  const tools = annotation.getByRole('region', { name: 'Annotation tools' });
  await expect(tools).toBeVisible();
  await tools.getByRole('button', { name: tool, exact: true }).click();
  await tools.getByRole('button', { name: `Use ${color}` }).click();

  const offset = (ordinal - 1) * 45;
  await drawStroke(
    annotation,
    { x: 180 + offset, y: 180 },
    { x: 360 + offset, y: 190 },
  );

  await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(true);
  await input.next({ modifierDown: false });
  await expect(tools).toBeHidden();
  await expect(mainWindow.getByText('Marked area ready · click to save and continue')).toBeVisible();

  const injected = await mainWindow.evaluate(async ({ text, recordedAt }) => {
    if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
    return window.markuprx.e2e.injectTranscript(text, recordedAt);
  }, { text: comment, recordedAt: Date.now() });
  expect(injected).toEqual({ success: true });

  // The synthetic final transcript uses the same duration estimate as production.
  // Keep its midpoint inside this issue's completion window with scheduling margin.
  const wordCount = comment.trim().split(/\s+/).length;
  const estimatedDurationMs = Math.min(3, Math.max(1, wordCount * 0.35)) * 1_000;
  await mainWindow.waitForTimeout(estimatedDurationMs / 2 + 400);
  await input.next({ primaryDown: true });
  await input.next({ primaryDown: false });

  await expect.poll(async () => (await diagnostics(mainWindow)).markedIssueCount).toBe(ordinal);
  await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(false);
  await expect(mainWindow.getByText(`${ordinal} ${ordinal === 1 ? 'issue' : 'issues'}`, { exact: true }))
    .toBeVisible();
}

async function findOnlySessionDirectory(outputRoot: string): Promise<string> {
  const entries = await readdir(outputRoot, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  expect(directories).toHaveLength(1);
  return join(outputRoot, directories[0].name);
}

async function seedPortraitSession(
  outputRoot: string,
  options: { id: string; sourceName: string },
): Promise<string> {
  const sessionDir = join(outputRoot, options.id);
  await mkdir(sessionDir, { recursive: true });
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId: options.id,
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_030_000,
    itemCount: 3,
    screenshotCount: 2,
    source: {
      id: `window:${options.id}`,
      name: options.sourceName,
    },
    environment: { os: 'test', version: '1' },
  }), 'utf8');
  await writeFile(
    join(sessionDir, 'feedback-report.md'),
    `# ${options.sourceName}\n\n> Portrait delete confirmation fixture.\n`,
    'utf8',
  );
  return sessionDir;
}

async function seedSessionHistory(
  outputRoot: string,
  count: number,
): Promise<void> {
  const fixtures = [
    ['Account Recovery Flow', 'Clarify the recovery options for locked accounts.'],
    ['Billing Summary', 'Keep invoice totals aligned with their billing periods.'],
    ['Notification Preferences', 'Group delivery choices by urgency and channel.'],
    ['Search Results', 'Keep applied filters visible while results update.'],
    ['Profile Editor', 'Preserve unsaved profile changes during avatar selection.'],
    ['Workspace Switcher', 'Make the current workspace easier to identify.'],
    ['File Upload', 'Explain which file types and sizes are accepted.'],
    ['Comment Composer', 'Keep formatting controls reachable on smaller screens.'],
    ['Activity Feed', 'Separate automated events from team comments.'],
    ['Team Directory', 'Make role and availability details easier to scan.'],
    ['Dashboard Filters', 'Retain selected filters between dashboard views.'],
    ['Audit Log', 'Clarify who performed each recorded action.'],
    ['Report Builder', 'Show the selected date range beside the report title.'],
    ['Mobile Navigation', 'Keep primary destinations reachable with one hand.'],
    ['Export Settings', 'Explain the selected file format and destination.'],
    ['Access Requests', 'Make approval status easier to scan.'],
    ['Team Invitations', 'Keep role details visible while invitations are pending.'],
    ['Checkout Preferences', 'Show the final total before the purchase action.'],
  ] as const;
  for (let index = 0; index < count; index += 1) {
    const ordinal = String(index + 1).padStart(2, '0');
    const [sourceName, summary] = fixtures[index] ?? [
      `Product Walkthrough ${ordinal}`,
      `Review the deterministic product walkthrough ${ordinal}.`,
    ];
    const sessionDir = join(outputRoot, `portrait-fixture-${ordinal}`);
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      join(sessionDir, 'metadata.json'),
      JSON.stringify({
        sessionId: `portrait-fixture-${ordinal}`,
        startTime: 1_700_000_000_000 + index * 60_000,
        endTime: 1_700_000_030_000 + index * 60_000,
        itemCount: index + 1,
        screenshotCount: index % 4,
        source: {
          id: `window:portrait:${ordinal}`,
          name: sourceName,
        },
        environment: { os: 'test', version: '1' },
      }),
      'utf8',
    );
    await writeFile(
      join(sessionDir, 'feedback-report.md'),
      `> ${summary}\n`,
      'utf8',
    );
  }
}

function markedIssueSection(report: string, ordinal: number): string {
  const heading = `### MX-${String(ordinal).padStart(3, '0')}`;
  const start = report.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const followingHeading = report.indexOf('\n### MX-', start + heading.length);
  const followingSection = report.indexOf('\n## ', start + heading.length);
  const possibleEnds = [followingHeading, followingSection].filter((value) => value >= 0);
  return report.slice(start, possibleEnds.length > 0 ? Math.min(...possibleEnds) : undefined);
}

function occurrences(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

async function seriousAccessibilityViolations(page: Page): Promise<unknown[]> {
  await page.evaluate(axe.source);
  return page.evaluate(async () => {
    const axeRuntime = (globalThis as typeof globalThis & {
      axe?: { run(root: Document): Promise<{ violations: Array<{
        id: string;
        impact: string | null;
        nodes: Array<{ target: unknown; failureSummary?: string }>;
      }> }> };
    }).axe;
    if (!axeRuntime) throw new Error('axe-core did not load in the renderer.');
    const results = await axeRuntime.run(document);
    return results.violations
      .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.map((node) => ({
          target: node.target,
          failureSummary: node.failureSummary,
        })),
      }));
  });
}

async function windowBounds(
  application: ElectronApplication,
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return application.evaluate(({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows()
      .find((candidate) => candidate.webContents.getURL() === url);
    return window?.getBounds() ?? null;
  }, page.url());
}

// At rest and once a report is ready, the popover is a compact bar: every
// control fits without scrolling.
async function expectCompactBar(application: ElectronApplication, page: Page): Promise<void> {
  await expect.poll(() => windowBounds(application, page)).toMatchObject({ width: 320, height: 80 });
  const overflow = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
  }));
  expect(overflow.viewportWidth).toBe(320);
  expect(overflow.viewportHeight).toBe(80);
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth);
  expect(overflow.documentHeight).toBeLessThanOrEqual(overflow.viewportHeight);
}

async function expectPortraitWindow(
  application: ElectronApplication,
  page: Page,
): Promise<void> {
  if (isWorkspacePage(page)) {
    // The workspace is a regular resizable window: it only has to fit its content.
    await expectNoHorizontalDocumentOverflow(page);
    return;
  }
  await expect.poll(() => windowBounds(application, page)).toMatchObject({ width: 460, height: 680 });

  const overflow = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(overflow.viewportWidth).toBe(460);
  expect(overflow.viewportHeight).toBe(680);
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth);
  expect(overflow.bodyWidth).toBeLessThanOrEqual(overflow.viewportWidth);
}

async function expectNoHorizontalDocumentOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth);
  expect(overflow.bodyWidth).toBeLessThanOrEqual(overflow.viewportWidth);
}

async function expectSinglePortraitScroller(
  page: Page,
  surfaceName: string,
): Promise<Locator> {
  const surface = page.getByRole('region', { name: surfaceName, exact: true });
  await expect(surface).toBeVisible();
  const metrics = await surface.evaluate((element) => {
    const scrollers = Array.from(
      element.querySelectorAll<HTMLElement>('.ff-portrait-surface__scroller'),
    ).filter((candidate) => {
      const style = getComputedStyle(candidate);
      return style.overflowY === 'auto' || style.overflowY === 'scroll';
    });
    return {
      count: scrollers.length,
      rect: scrollers[0]
        ? (() => {
            const box = scrollers[0].getBoundingClientRect();
            return {
              left: box.left,
              top: box.top,
              right: box.right,
              bottom: box.bottom,
              width: box.width,
              height: box.height,
            };
          })()
        : null,
      nestedVerticalScrollers: scrollers[0]
        ? Array.from(scrollers[0].querySelectorAll<HTMLElement>('*'))
          .filter((candidate) => {
            const style = getComputedStyle(candidate);
            const box = candidate.getBoundingClientRect();
            return (style.overflowY === 'auto' || style.overflowY === 'scroll')
              && style.display !== 'none'
              && style.visibility !== 'hidden'
              && box.width > 0
              && box.height > 0;
          })
          .map((candidate) => ({
            tag: candidate.tagName.toLowerCase(),
            className: candidate.className,
            overflowY: getComputedStyle(candidate).overflowY,
            clientHeight: candidate.clientHeight,
            scrollHeight: candidate.scrollHeight,
          }))
        : [],
      viewport: {
        width: window.visualViewport?.width ?? window.innerWidth,
        height: window.visualViewport?.height ?? window.innerHeight,
      },
      documentOverflow:
        document.documentElement.scrollWidth > window.innerWidth
        || document.body.scrollWidth > window.innerWidth,
      scrollerOverflow: scrollers.some(
        (candidate) => candidate.scrollWidth > candidate.clientWidth,
      ),
      overflowCandidates: scrollers[0]
        ? Array.from(scrollers[0].querySelectorAll<HTMLElement>('*'))
          .filter((candidate) => {
            const candidateBox = candidate.getBoundingClientRect();
            const scrollerBox = scrollers[0].getBoundingClientRect();
            return candidateBox.right > scrollerBox.right + 0.5
              || candidateBox.left < scrollerBox.left - 0.5
              || candidate.scrollWidth > candidate.clientWidth + 0.5;
          })
          .slice(0, 12)
          .map((candidate) => ({
            tag: candidate.tagName.toLowerCase(),
            className: candidate.className,
            text: candidate.textContent?.trim().slice(0, 60) ?? '',
            clientWidth: candidate.clientWidth,
            scrollWidth: candidate.scrollWidth,
            rect: {
              left: candidate.getBoundingClientRect().left,
              right: candidate.getBoundingClientRect().right,
            },
          }))
        : [],
    };
  });
  expect(metrics.count).toBe(1);
  expect(metrics.nestedVerticalScrollers).toEqual([]);
  expect(metrics.documentOverflow).toBe(false);
  expect(metrics.scrollerOverflow, JSON.stringify(metrics.overflowCandidates, null, 2)).toBe(false);
  expect(metrics.rect).not.toBeNull();
  expect(metrics.rect!.width).toBeGreaterThan(0);
  expect(metrics.rect!.height).toBeGreaterThan(0);
  expect(metrics.rect!.left).toBeGreaterThanOrEqual(0);
  expect(metrics.rect!.top).toBeGreaterThanOrEqual(0);
  expect(metrics.rect!.right).toBeLessThanOrEqual(metrics.viewport.width);
  expect(metrics.rect!.bottom).toBeLessThanOrEqual(metrics.viewport.height);
  return surface.locator('.ff-portrait-surface__scroller');
}

async function expectActionsWithinPortrait(actions: Locator[]): Promise<void> {
  for (const action of actions) {
    const viewport = await viewportSize(action.page());
    await action.scrollIntoViewIfNeeded();
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  }
}

const SETTINGS_SECTION_IDS: Record<string, string> = {
  General: 'general',
  Recording: 'recording',
  Appearance: 'appearance',
  Hotkeys: 'hotkeys',
  Providers: 'providers',
  'Feedback Service': 'feedback-service',
  Advanced: 'advanced',
};

function settingsSection(scope: Page | Locator, name: string): Locator {
  return scope.locator(`#markuprx-settings-${SETTINGS_SECTION_IDS[name]}`);
}

async function revealSettingsSection(scope: Page | Locator, name: string): Promise<Locator> {
  const section = settingsSection(scope, name);
  await section.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  return section;
}

async function expectSettingsSectionAtTop(settings: Locator, name: string): Promise<void> {
  const heading = settingsSection(settings, name).getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(name);
  await expect.poll(() => heading.evaluate((element) => {
    const scroller = document.getElementById('markuprx-settings-panel')!;
    const headingBox = element.getBoundingClientRect();
    const scrollerBox = scroller.getBoundingClientRect();
    const atEnd = scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
    return headingBox.top >= scrollerBox.top - 1
      && headingBox.bottom <= scrollerBox.bottom + 1
      && (atEnd || headingBox.top - scrollerBox.top < 40);
  })).toBe(true);
}

async function setRendererTheme(
  page: Page,
  theme: 'light' | 'dark',
): Promise<void> {
  await page.evaluate(async (nextTheme) => {
    await window.markuprx.settings.set('theme', nextTheme);
    window.dispatchEvent(new CustomEvent('markuprx:settings-updated', {
      detail: { type: 'appearance' },
    }));
  }, theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function setActiveWindowZoom(
  application: ElectronApplication,
  page: Page,
  factor: number,
): Promise<void> {
  const pageUrl = page.url();
  const updated = await application.evaluate(({ BrowserWindow }, options) => {
    const window = BrowserWindow.getAllWindows()
      .find((candidate) => candidate.webContents.getURL() === options.url);
    if (!window) return null;
    window.webContents.setZoomFactor(options.factor);
    // Content bounds: the workspace window has a frame, the popover does not.
    return {
      bounds: window.getContentBounds(),
      zoomFactor: window.webContents.getZoomFactor(),
    };
  }, { url: pageUrl, factor });
  expect(updated).not.toBeNull();
  expect(updated!.zoomFactor).toBe(factor);
  await expect.poll(() => page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    visualWidth: window.visualViewport?.width ?? 0,
    visualHeight: window.visualViewport?.height ?? 0,
  }))).toEqual({
    // innerWidth/innerHeight drop the fraction an odd content size leaves.
    width: Math.floor(updated!.bounds.width / factor),
    height: Math.floor(updated!.bounds.height / factor),
    visualWidth: updated!.bounds.width / factor,
    visualHeight: updated!.bounds.height / factor,
  });
}

interface RgbColor {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

function parseCssColor(value: string): RgbColor {
  const hex = value.trim().match(/^#([\da-f]{6})([\da-f]{2})?$/i);
  if (hex) {
    return {
      red: Number.parseInt(hex[1].slice(0, 2), 16),
      green: Number.parseInt(hex[1].slice(2, 4), 16),
      blue: Number.parseInt(hex[1].slice(4, 6), 16),
      alpha: hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1,
    };
  }
  const rgb = value.trim().match(/^rgba?\(([^)]+)\)$/i);
  if (!rgb) throw new Error(`Unsupported CSS color: ${value}`);
  const channels = rgb[1].split(',').map((channel) => Number.parseFloat(channel.trim()));
  return {
    red: channels[0],
    green: channels[1],
    blue: channels[2],
    alpha: channels[3] ?? 1,
  };
}

function compositeColor(foreground: RgbColor, background: RgbColor): RgbColor {
  return {
    red: foreground.red * foreground.alpha + background.red * (1 - foreground.alpha),
    green: foreground.green * foreground.alpha + background.green * (1 - foreground.alpha),
    blue: foreground.blue * foreground.alpha + background.blue * (1 - foreground.alpha),
    alpha: 1,
  };
}

function colorContrast(first: RgbColor, second: RgbColor): number {
  const luminance = (color: RgbColor): number => {
    const linear = [color.red, color.green, color.blue].map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const brighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (brighter + 0.05) / (darker + 0.05);
}

async function expectStablePortraitSurface(
  page: Page,
  surfaceName: string,
  theme: 'light' | 'dark',
): Promise<void> {
  const surface = page.getByRole('region', { name: surfaceName, exact: true });
  await expect.poll(() => surface.evaluate((element) => ({
    theme: document.documentElement.dataset.theme,
    opacity: getComputedStyle(element).opacity,
    visible: element.getBoundingClientRect().width > 0
      && element.getBoundingClientRect().height > 0,
  }))).toEqual({ theme, opacity: '1', visible: true });
  await expect.poll(() => surface.locator('.ff-list-item-enter').evaluateAll((elements) =>
    elements.every((element) => getComputedStyle(element).opacity === '1'))).toBe(true);

  await expect.poll(() => surface.evaluate((element) => {
    const card = element.closest<HTMLElement>('.ff-shell__card');
    const back = element.querySelector<HTMLElement>('.ff-portrait-surface__back');
    const icon = back?.querySelector<SVGElement>('svg[aria-hidden="true"]');
    const iconPath = icon?.querySelector('path');
    const surfaceBox = element.getBoundingClientRect();
    const backBox = back?.getBoundingClientRect();
    const iconBox = icon?.getBoundingClientRect();
    return {
      cardOpacity: card ? getComputedStyle(card).opacity : null,
      cardTransform: card ? getComputedStyle(card).transform : null,
      surfaceBox: {
        left: surfaceBox.left,
        top: surfaceBox.top,
        right: surfaceBox.right,
        bottom: surfaceBox.bottom,
      },
      viewport: {
        width: window.visualViewport?.width ?? window.innerWidth,
        height: window.visualViewport?.height ?? window.innerHeight,
      },
      backBox: backBox
        ? { left: backBox.left, top: backBox.top, right: backBox.right, bottom: backBox.bottom }
        : null,
      icon: icon
        ? {
            tag: icon.tagName.toLowerCase(),
            pathCount: icon.querySelectorAll('path').length,
            stroke: iconPath ? getComputedStyle(iconPath).stroke : null,
            color: getComputedStyle(icon).color,
            opacity: getComputedStyle(icon).opacity,
            visibility: getComputedStyle(icon).visibility,
            width: iconBox?.width ?? 0,
            height: iconBox?.height ?? 0,
          }
        : null,
    };
  })).toMatchObject({
    // Only the popover wraps its surfaces in the animated shell card.
    ...(isWorkspacePage(page) ? {} : { cardOpacity: '1', cardTransform: 'none' }),
  });
  // Workspace views are left through the rail, so they have no back arrow;
  // where one exists, it must be visible and legible.
  const hasBack = await surface.locator('.ff-portrait-surface__back').count() > 0;
  if (isWorkspacePage(page)) expect(hasBack).toBe(false);
  if (hasBack) {
    await expect.poll(() => surface.evaluate((element) => {
      const icon = element.querySelector<SVGElement>('.ff-portrait-surface__back svg[aria-hidden="true"]');
      return icon && {
        tag: icon.tagName.toLowerCase(),
        pathCount: icon.querySelectorAll('path').length,
        opacity: getComputedStyle(icon).opacity,
        visibility: getComputedStyle(icon).visibility,
      };
    })).toEqual({ tag: 'svg', pathCount: 1, opacity: '1', visibility: 'visible' });
  }

  if (hasBack) {
    const headerGeometry = await surface.evaluate((element) => {
      const back = element.querySelector<HTMLElement>('.ff-portrait-surface__back')!;
      const icon = back.querySelector<SVGElement>('svg[aria-hidden="true"]')!;
      const iconPath = icon.querySelector('path')!;
      const surfaceBox = element.getBoundingClientRect();
      const backBox = back.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      return {
        surfaceBox: {
          left: surfaceBox.left,
          top: surfaceBox.top,
          right: surfaceBox.right,
          bottom: surfaceBox.bottom,
        },
        backBox: { left: backBox.left, right: backBox.right },
        iconBox: {
          width: iconBox.width,
          height: iconBox.height,
          color: getComputedStyle(icon).color,
          stroke: getComputedStyle(iconPath).stroke,
        },
        palette: {
          icon: getComputedStyle(iconPath).stroke,
          button: getComputedStyle(back).backgroundColor,
          header: getComputedStyle(back.parentElement!).backgroundColor,
        },
        width: window.innerWidth,
        height: window.innerHeight,
      };
    });
    expect(headerGeometry.surfaceBox.left).toBeGreaterThanOrEqual(0);
    expect(headerGeometry.surfaceBox.right).toBeLessThanOrEqual(headerGeometry.width);
    expect(headerGeometry.surfaceBox.top).toBeGreaterThanOrEqual(0);
    expect(headerGeometry.surfaceBox.bottom).toBeLessThanOrEqual(headerGeometry.height);
    expect(headerGeometry.backBox.left).toBeGreaterThanOrEqual(0);
    expect(headerGeometry.backBox.right).toBeLessThanOrEqual(headerGeometry.width);
    expect(headerGeometry.iconBox.width).toBeGreaterThan(0);
    expect(headerGeometry.iconBox.height).toBeGreaterThan(0);
    expect(headerGeometry.iconBox.color).not.toBe('rgba(0, 0, 0, 0)');
    expect(headerGeometry.iconBox.stroke).not.toBe('none');
    const backBackground = compositeColor(
      parseCssColor(headerGeometry.palette.button),
      parseCssColor(headerGeometry.palette.header),
    );
    const backIconContrast = colorContrast(
      parseCssColor(headerGeometry.palette.icon),
      backBackground,
    );
    expect(backIconContrast).toBeGreaterThanOrEqual(3);

    const back = surface.locator('.ff-portrait-surface__back');
    const backScreenshot = await back.screenshot({ animations: 'disabled' });
    const { data: backPixels, info: backImage } = await sharp(backScreenshot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const insetX = Math.floor(backImage.width * 0.22);
    const insetY = Math.floor(backImage.height * 0.22);
    let contrastingIconPixels = 0;
    for (let y = insetY; y < backImage.height - insetY; y += 1) {
      for (let x = insetX; x < backImage.width - insetX; x += 1) {
        const offset = (y * backImage.width + x) * backImage.channels;
        const pixel = {
          red: backPixels[offset],
          green: backPixels[offset + 1],
          blue: backPixels[offset + 2],
          alpha: backPixels[offset + 3] / 255,
        };
        if (colorContrast(pixel, backBackground) >= 3) contrastingIconPixels += 1;
      }
    }
    expect(contrastingIconPixels).toBeGreaterThanOrEqual(8);
    if (process.env.PORTRAIT_VISUAL_DIAGNOSTICS === '1') {
      console.log(
        `[portrait-back] ${surfaceName}: contrast=${backIconContrast.toFixed(2)}, `
        + `paintedPixels=${contrastingIconPixels}`,
      );
    }
  }

  const palette = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return {
      pageBackground: root.getPropertyValue('--bg-primary').trim(),
      shellSurface: root.getPropertyValue('--ff-surface').trim(),
      shellText: root.getPropertyValue('--ff-text-primary').trim(),
    };
  });
  const surfaceColor = compositeColor(
    parseCssColor(palette.shellSurface),
    parseCssColor(palette.pageBackground),
  );
  expect(colorContrast(parseCssColor(palette.shellText), surfaceColor))
    .toBeGreaterThanOrEqual(4.5);
  expect(await seriousAccessibilityViolations(page)).toEqual([]);
}

async function expectCompactSettingsPage(settings: Locator): Promise<void> {
  // A section menu sits beside compact cards; it lists every section in
  // order, marks the one on screen and jumps to the one picked.
  const menu = settings.getByRole('navigation', { name: 'Settings sections' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('button')).toHaveText([
    'General', 'Recording', 'Appearance', 'Hotkeys', 'Providers', 'Feedback Service', 'Advanced',
  ]);
  await expect(menu.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'true');
  const cards = await settings.locator('.ff-settings-card').evaluateAll((elements) => (
    elements.slice(0, 4).map((element) => {
      const style = getComputedStyle(element);
      return { paddingTop: style.paddingTop, paddingLeft: style.paddingLeft };
    })
  ));
  expect(cards.length).toBeGreaterThan(0);
  for (const card of cards) {
    expect(card).toEqual({ paddingTop: '10px', paddingLeft: '14px' });
  }
  const menuBox = await menu.boundingBox();
  const generalBox = await settings.locator('#markuprx-settings-general').boundingBox();
  expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(generalBox!.x);

  await menu.getByRole('button', { name: 'Advanced' }).click();
  await expect(menu.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-current', 'true');
  await expect(settings.getByRole('heading', { name: 'Advanced', exact: true })).toBeInViewport();
  // The menu stays on screen while the page scrolls.
  await expect(menu).toBeInViewport();
  await menu.getByRole('button', { name: 'General' }).click();
  await expect(menu.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'true');
}

async function expectCompactHistoryRows(page: Page, history: Locator): Promise<void> {
  // History lists one session per dense line across the whole panel: title,
  // counts, date and actions side by side, no tall cards.
  const rows = history.getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  const layout = await history.evaluate((element) => {
    const surface = element.getBoundingClientRect();
    const items = Array.from(element.querySelectorAll<HTMLElement>('[role="listitem"]')).slice(0, 5);
    return {
      surfaceWidth: surface.width,
      windowWidth: window.innerWidth,
      rows: items.map((row) => {
        const box = row.getBoundingClientRect();
        const open = row.querySelector<HTMLElement>('[aria-label="Open session"]')!.getBoundingClientRect();
        const name = row.querySelector<HTMLElement>('.ff-history-row__name')!.getBoundingClientRect();
        return {
          height: box.height,
          width: box.width,
          openTop: open.top - box.top,
          openBottom: box.bottom - open.bottom,
          openRight: box.right - open.right,
          nameTop: name.top - box.top,
        };
      }),
    };
  });
  if (isWorkspacePage(page)) {
    // The panel is not a narrow centered column any more.
    expect(layout.surfaceWidth).toBeGreaterThan(layout.windowWidth * 0.6);
  }
  for (const row of layout.rows) {
    expect(row.height).toBeLessThanOrEqual(64);
    // Actions sit on the same line as the title, inside the row.
    expect(row.openTop).toBeGreaterThanOrEqual(0);
    expect(row.openBottom).toBeGreaterThanOrEqual(0);
    expect(row.openRight).toBeGreaterThanOrEqual(0);
    expect(row.nameTop).toBeLessThan(row.height / 2);
  }
}

async function expectNormalizedPortraitMetrics(
  page: Page,
  surfaceName: string,
  primaryAction: Locator,
): Promise<void> {
  const surface = page.getByRole('region', { name: surfaceName, exact: true });
  const content = surface.locator('.ff-portrait-content');
  const card = content.locator('.ff-portrait-card').first();
  await expect(content).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(primaryAction).toBeVisible();

  const metrics = await surface.evaluate((element) => {
    const header = element.querySelector<HTMLElement>('.ff-portrait-surface__header')!;
    const back = header.querySelector<HTMLElement>('.ff-portrait-surface__back');
    const heading = header.querySelector<HTMLElement>('h1')!;
    const scroller = element.querySelector<HTMLElement>('.ff-portrait-surface__scroller')!;
    const contentElement = scroller.querySelector<HTMLElement>('.ff-portrait-content')!;
    const cardElement = contentElement.querySelector<HTMLElement>('.ff-portrait-card')!;
    const footer = element.querySelector<HTMLElement>('.ff-portrait-surface__footer');
    const rootStyle = getComputedStyle(element);
    const surfaceBox = element.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const backBox = back?.getBoundingClientRect();
    const scrollerBox = scroller.getBoundingClientRect();
    const contentBox = contentElement.getBoundingClientRect();
    const headerStyle = getComputedStyle(header);
    const headingStyle = getComputedStyle(heading);
    const contentStyle = getComputedStyle(contentElement);
    const cardStyle = getComputedStyle(cardElement);
    const footerStyle = footer ? getComputedStyle(footer) : null;
    return {
      tokens: {
        inlineInset: rootStyle.getPropertyValue('--ff-portrait-inline-inset').trim(),
        cardRadius: rootStyle.getPropertyValue('--ff-portrait-card-radius').trim(),
        cardPadding: rootStyle.getPropertyValue('--ff-portrait-card-padding').trim(),
        itemGap: rootStyle.getPropertyValue('--ff-portrait-item-gap').trim(),
        controlHeight: rootStyle.getPropertyValue('--ff-portrait-control-height').trim(),
        bodyFontSize: rootStyle.getPropertyValue('--ff-portrait-body-font-size').trim(),
      },
      surface: { width: surfaceBox.width },
      header: {
        width: headerBox.width,
        height: headerBox.height,
        paddingTop: headerStyle.paddingTop,
        paddingRight: headerStyle.paddingRight,
        paddingBottom: headerStyle.paddingBottom,
        paddingLeft: headerStyle.paddingLeft,
      },
      back: backBox ? { width: backBox.width, height: backBox.height } : null,
      heading: { fontSize: headingStyle.fontSize, lineHeight: headingStyle.lineHeight },
      scroller: {
        width: scrollerBox.width,
        overflowX: getComputedStyle(scroller).overflowX,
        overflowY: getComputedStyle(scroller).overflowY,
      },
      content: {
        width: contentBox.width,
        leftInset: contentBox.left - surfaceBox.left,
        rightInset: surfaceBox.right - contentBox.right,
        paddingLeft: contentStyle.paddingLeft,
        paddingRight: contentStyle.paddingRight,
      },
      card: {
        borderRadius: cardStyle.borderRadius,
        paddingTop: cardStyle.paddingTop,
        paddingRight: cardStyle.paddingRight,
        paddingBottom: cardStyle.paddingBottom,
        paddingLeft: cardStyle.paddingLeft,
      },
      footer: footer
        ? {
            width: footer.getBoundingClientRect().width,
            borderTopWidth: footerStyle!.borderTopWidth,
            flexShrink: footerStyle!.flexShrink,
          }
        : null,
    };
  });

  if (isWorkspacePage(page)) {
    // The workspace panel is wider than the popover: same tokens, header,
    // spacing and card style, without the popover's fixed widths.
    expect(metrics).toMatchObject({
      tokens: {
        inlineInset: '14px',
        cardRadius: '12px',
        cardPadding: '12px',
        itemGap: '12px',
        controlHeight: '40px',
        bodyFontSize: '13px',
      },
      header: {
        height: 65,
        paddingTop: '12px',
        paddingRight: '14px',
        paddingBottom: '12px',
        paddingLeft: '14px',
      },
      // The rail leads out of a workspace view: no back arrow.
      back: null,
      heading: { fontSize: '18px', lineHeight: '22px' },
      scroller: { overflowX: 'hidden', overflowY: 'auto' },
      content: { leftInset: 0, paddingLeft: '14px', paddingRight: '14px' },
      card: {
        borderRadius: '12px',
        paddingTop: '12px',
        paddingRight: '12px',
        paddingBottom: '12px',
        paddingLeft: '12px',
      },
    });
    expect(metrics.header.width).toBe(metrics.surface.width);
    expect(metrics.scroller.width).toBe(metrics.surface.width);
    if (metrics.footer) {
      expect(metrics.footer).toEqual({
        width: metrics.surface.width,
        borderTopWidth: '1px',
        flexShrink: '0',
      });
    }
    const workspaceActionBox = await primaryAction.boundingBox();
    expect(workspaceActionBox).not.toBeNull();
    expect(workspaceActionBox!.height).toBeGreaterThanOrEqual(40);
    return;
  }

  expect(metrics).toMatchObject({
    tokens: {
      inlineInset: '14px',
      cardRadius: '12px',
      cardPadding: '12px',
      itemGap: '12px',
      controlHeight: '40px',
      bodyFontSize: '13px',
    },
    surface: { width: 438 },
    header: {
      width: 438,
      height: 65,
      paddingTop: '12px',
      paddingRight: '14px',
      paddingBottom: '12px',
      paddingLeft: '14px',
    },
    back: { width: 36, height: 36 },
    heading: { fontSize: '18px', lineHeight: '22px' },
    scroller: { width: 438, overflowX: 'hidden', overflowY: 'auto' },
    content: {
      width: 430,
      leftInset: 0,
      rightInset: 8,
      paddingLeft: '14px',
      paddingRight: '14px',
    },
    card: {
      borderRadius: '12px',
      paddingTop: '12px',
      paddingRight: '12px',
      paddingBottom: '12px',
      paddingLeft: '12px',
    },
  });
  if (metrics.footer) {
    expect(metrics.footer).toEqual({ width: 438, borderTopWidth: '1px', flexShrink: '0' });
  }
  const actionBox = await primaryAction.boundingBox();
  expect(actionBox).not.toBeNull();
  expect(actionBox!.height).toBeGreaterThanOrEqual(40);
}

async function pngPixelDigest(input: Buffer | string): Promise<{
  digest: string;
  height: number;
  width: number;
}> {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    digest: createHash('sha256').update(data).digest('hex'),
    height: info.height,
    width: info.width,
  };
}

function expectPerceptuallyEquivalentPng(actual: Buffer, expected: Buffer): void {
  const comparePng = playwrightCoreUtils.getComparator('image/png');
  const comparison = comparePng(actual, expected, {
    maxDiffPixelRatio: PUBLIC_SCREENSHOT_MAX_DIFF_PIXEL_RATIO,
  });
  expect(comparison?.errorMessage).toBeUndefined();
}

async function expectPublicPortraitScreenshot(
  page: Page,
  publicFilename: typeof publicScreenshotNames[number],
  snapshotFilename: string,
  masks: Array<{ locator: Locator; expectedCount: number }> = [],
): Promise<void> {
  for (const { locator, expectedCount } of masks) {
    await expect(locator).toHaveCount(expectedCount);
  }
  const workspace = isWorkspacePage(page);
  const expectedSize = workspace ? await viewportSize(page) : { width: 460, height: 680 };
  if (workspace) {
    expect(expectedSize.width).toBeGreaterThanOrEqual(760);
    expect(expectedSize.height).toBeGreaterThanOrEqual(480);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(expectedSize.width - 1, expectedSize.height - 1);
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame()));
    await new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame()));
  });
  await expect.poll(() => page.evaluate(() => document.getAnimations()
    .filter((animation) => animation.playState === 'running').length)).toBe(0);
  const focusState = await page.evaluate(() => ({
    activeElement: document.activeElement?.tagName.toLowerCase() ?? null,
    focusVisible: Array.from(document.querySelectorAll<HTMLElement>(':focus-visible')).map(
      (element) => ({
        ariaLabel: element.getAttribute('aria-label'),
        className: element.className,
        tag: element.tagName.toLowerCase(),
        text: element.textContent?.trim().slice(0, 60) ?? '',
      }),
    ),
  }));
  expect(focusState).toEqual({ activeElement: 'body', focusVisible: [] });
  await expectNoHorizontalDocumentOverflow(page);
  await expectQaAssistantPublicCopy(page);
  const runtime = await page.evaluate(() => ({
    fontStatus: document.fonts.status,
    height: innerHeight,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    scale: visualViewport?.scale ?? 0,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    width: innerWidth,
  }));
  expect(runtime).toEqual({
    fontStatus: 'loaded',
    height: expectedSize.height,
    locale: 'en-US',
    reducedMotion: true,
    scale: 1,
    timeZone: 'UTC',
    width: expectedSize.width,
  });

  const publicCopy = await visibleAccessibleCopy(page);
  expect(publicCopy).not.toMatch(/markuprx-electron-ui-|\/Users\/[^/\s]+|\/var\/folders\/|[A-Z]:\\Users\\/i);
  expect(publicCopy).not.toMatch(/\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/);
  expect(publicCopy).not.toMatch(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/);

  const screenshot = await page.screenshot({
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: masks.map(({ locator }) => locator),
    maskColor: '#e5e7eb',
  });
  const metadata = await sharp(screenshot).metadata();
  expect({
    comments: metadata.comments,
    exif: metadata.exif,
    format: metadata.format,
    height: metadata.height,
    iptc: metadata.iptc,
    width: metadata.width,
    xmp: metadata.xmp,
  }).toEqual({
    comments: undefined,
    exif: undefined,
    format: 'png',
    height: expectedSize.height,
    iptc: undefined,
    width: expectedSize.width,
    xmp: undefined,
  });
  await expect(screenshot).toMatchSnapshot(snapshotFilename, {
    maxDiffPixelRatio: PUBLIC_SCREENSHOT_MAX_DIFF_PIXEL_RATIO,
  });

  if (updatePublicScreenshots) {
    expect(process.platform).toBe(publicScreenshotPlatform);
    await mkdir(publicScreenshotRoot, { recursive: true });
    await writeFile(join(publicScreenshotRoot, publicFilename), screenshot);
  }

  await mkdir(publicScreenshotProofRoot, { recursive: true });
  await writeFile(join(publicScreenshotProofRoot, `${publicFilename}.actual.png`), screenshot);
  const actualPixels = await pngPixelDigest(screenshot);

  if (process.platform === publicScreenshotPlatform) {
    const expectedPublic = await readFile(join(publicScreenshotRoot, publicFilename));
    expectPerceptuallyEquivalentPng(screenshot, expectedPublic);
  } else {
    expect(updatePublicScreenshots).toBe(false);
  }

  await writeFile(
    join(publicScreenshotProofRoot, `${publicFilename}.sha256`),
    `${actualPixels.digest}\n`,
    'utf8',
  );
}

async function expectContainedDialog(page: Page, dialogName: string | RegExp): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: dialogName });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveClass(/\bff-contained-dialog\b/);
  await expect(dialog.locator('[role="dialog"]')).toHaveCount(0);

  const layout = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const layer = element.parentElement;
    return {
      box: {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
      },
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      layerClass: layer?.className ?? '',
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  expect(layout.box.left).toBeGreaterThanOrEqual(12);
  expect(layout.box.top).toBeGreaterThanOrEqual(12);
  expect(layout.box.right).toBeLessThanOrEqual(layout.viewportWidth - 12);
  expect(layout.box.bottom).toBeLessThanOrEqual(layout.viewportHeight - 12);
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
  expect(layout.layerClass).toContain('ff-contained-dialog-layer');
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.bodyWidth).toBeLessThanOrEqual(layout.viewportWidth);
  return dialog;
}

async function expectSingleContainedDialogScroller(dialog: Locator): Promise<Locator> {
  const viewport = await viewportSize(dialog.page());
  const metrics = await dialog.evaluate((element) => {
    const renderedVerticalScrollers = Array.from(element.querySelectorAll<HTMLElement>('*'))
      .filter((candidate) => {
        const style = getComputedStyle(candidate);
        const box = candidate.getBoundingClientRect();
        return (style.overflowY === 'auto' || style.overflowY === 'scroll')
          && style.display !== 'none'
          && style.visibility !== 'hidden'
          && box.width > 0
          && box.height > 0;
      });
    return renderedVerticalScrollers.map((candidate) => {
      const box = candidate.getBoundingClientRect();
      return {
        className: candidate.className,
        height: box.height,
        horizontalOverflow: candidate.scrollWidth > candidate.clientWidth,
        left: box.left,
        right: box.right,
        width: box.width,
      };
    });
  });
  expect(metrics).toHaveLength(1);
  expect(metrics[0]).toMatchObject({
    className: 'ff-contained-dialog__body',
    horizontalOverflow: false,
  });
  expect(metrics[0].width).toBeGreaterThan(0);
  expect(metrics[0].height).toBeGreaterThan(0);
  expect(metrics[0].left).toBeGreaterThanOrEqual(0);
  expect(metrics[0].right).toBeLessThanOrEqual(viewport.width);
  return dialog.locator('.ff-contained-dialog__body');
}

async function measureReviewContrast(
  review: Locator,
  bodyText: string,
): Promise<{
  shellMatchesTheme: boolean;
  shellOpaque: boolean;
  bodyContrast: number;
  footerContrast: number;
}> {
  return review.evaluate((surface, expectedBodyText) => {
    interface Rgba {
      r: number;
      g: number;
      b: number;
      a: number;
    }

    const parseColor = (value: string): Rgba => {
      const normalized = value.trim();
      const hex = normalized.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
      if (hex) {
        return {
          r: Number.parseInt(hex[1], 16),
          g: Number.parseInt(hex[2], 16),
          b: Number.parseInt(hex[3], 16),
          a: 1,
        };
      }
      const channels = normalized.match(/^rgba?\(([^)]+)\)$/i)?.[1]
        .split(',')
        .map((channel) => Number.parseFloat(channel.trim()));
      if (!channels || channels.length < 3) {
        throw new Error(`Unsupported computed color: ${value}`);
      }
      return {
        r: channels[0],
        g: channels[1],
        b: channels[2],
        a: channels[3] ?? 1,
      };
    };
    const composite = (foreground: Rgba, background: Rgba): Rgba => ({
      r: foreground.r * foreground.a + background.r * (1 - foreground.a),
      g: foreground.g * foreground.a + background.g * (1 - foreground.a),
      b: foreground.b * foreground.a + background.b * (1 - foreground.a),
      a: 1,
    });
    const luminance = (color: Rgba): number => {
      const linearize = (channel: number): number => {
        const normalized = channel / 255;
        return normalized <= 0.04045
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linearize(color.r)
        + 0.7152 * linearize(color.g)
        + 0.0722 * linearize(color.b);
    };
    const contrast = (foreground: Rgba, background: Rgba): number => {
      const first = luminance(foreground);
      const second = luminance(background);
      const lighter = Math.max(first, second);
      const darker = Math.min(first, second);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const shell = surface.closest('.ff-review-shell');
    const body = [...surface.querySelectorAll('p')]
      .find((candidate) => candidate.textContent?.trim() === expectedBodyText);
    const footer = [...surface.querySelectorAll('.ff-review-actions button')]
      .find((candidate) => candidate.textContent?.trim() === 'Open Folder');
    if (!shell || !body || !footer) {
      throw new Error('Review contrast fixtures were not found.');
    }

    const shellColor = parseColor(getComputedStyle(shell).backgroundColor);
    const themeColor = parseColor(
      getComputedStyle(document.documentElement).getPropertyValue('--bg-primary'),
    );
    const transparentCanvas = { r: 0, g: 0, b: 0, a: 1 };
    const shellBackground = composite(shellColor, transparentCanvas);
    const footerStyle = getComputedStyle(footer);
    const footerBackground = composite(
      parseColor(footerStyle.backgroundColor),
      shellBackground,
    );
    const closeEnough = (left: number, right: number) => Math.abs(left - right) < 1;

    return {
      shellMatchesTheme: closeEnough(shellColor.r, themeColor.r)
        && closeEnough(shellColor.g, themeColor.g)
        && closeEnough(shellColor.b, themeColor.b),
      shellOpaque: shellColor.a === 1,
      bodyContrast: contrast(parseColor(getComputedStyle(body).color), shellBackground),
      footerContrast: contrast(parseColor(footerStyle.color), footerBackground),
    };
  }, bodyText);
}

async function reviewItemFocusState(item: Locator): Promise<{
  focused: boolean;
  ariaCurrent: string | null;
  tabIndex: number;
}> {
  return item.evaluate((element) => ({
    focused: document.activeElement === element,
    ariaCurrent: element.getAttribute('aria-current'),
    tabIndex: (element as HTMLElement).tabIndex,
  }));
}

async function clickApplicationMenuItem(
  application: ElectronApplication,
  menuLabel: string,
  itemLabel: string,
): Promise<void> {
  await application.evaluate(({ Menu }, labels) => {
    const menu = Menu.getApplicationMenu()?.items
      .find((candidate) => candidate.label === labels.menuLabel);
    const item = menu?.submenu?.items
      .find((candidate) => candidate.label === labels.itemLabel);
    if (!item) throw new Error('Application menu item not found.');
    item.click();
  }, { menuLabel, itemLabel });
}

async function expectHudWindow(
  application: ElectronApplication,
  page: Page,
  size: { width: number; height: number },
): Promise<void> {
  const pageUrl = page.url();
  const bounds = await application.evaluate(({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows()
      .find((candidate) => candidate.webContents.getURL() === url);
    return window?.getBounds() ?? null;
  }, pageUrl);
  expect(bounds).toMatchObject(size);

  const layout = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    cardHeight: document.querySelector<HTMLElement>('.ff-shell__card')?.offsetHeight,
    documentHeight: document.documentElement.scrollHeight,
    bodyHeight: document.body.scrollHeight,
  }));
  expect(layout.viewportWidth).toBe(size.width);
  expect(layout.viewportHeight).toBe(size.height);
  expect(layout.cardHeight).toBe(size.height);
  expect(layout.documentHeight).toBeLessThanOrEqual(layout.viewportHeight);
  expect(layout.bodyHeight).toBeLessThanOrEqual(layout.viewportHeight);
}

test.describe('QA Assistant desktop application', () => {
  let application: ElectronApplication | null = null;
  let harness: ElectronHarnessEnvironment;

  test.beforeEach(async () => {
    harness = await createElectronHarnessEnvironment();
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) {
      if (harness.logs.length > 0) {
        await testInfo.attach('electron.log', {
          body: Buffer.from(`${harness.logs.join('\n')}\n`),
          contentType: 'text/plain',
        });
      }
      const sessionEntries = await readdir(harness.outputRoot, { withFileTypes: true })
        .catch(() => []);
      const diagnosticFiles = [
        ['metadata.json', 'application/json'],
        ['feedback-report.md', 'text/markdown'],
        ['processing-trace.json', 'application/json'],
      ] as const;

      for (const entry of sessionEntries.filter((candidate) => candidate.isDirectory())) {
        for (const [filename, contentType] of diagnosticFiles) {
          const body = await readFile(join(harness.outputRoot, entry.name, filename))
            .catch(() => null);
          if (body) {
            await testInfo.attach(`${entry.name}-${filename}`, { body, contentType });
          }
        }
      }
    }
    if (application) {
      // A quit that never finishes must not block the next tests: kill the
      // process after a bounded wait and record that it happened.
      const closing = application;
      const closed = await Promise.race([
        closing.close().then(() => true, () => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
      ]);
      if (!closed) {
        testInfo.annotations.push({
          type: 'teardown',
          description: 'The application did not quit within 15 s and was killed.',
        });
        closing.process().kill('SIGKILL');
      }
    }
    application = null;
    await harness.cleanup();
  });

  test('launches QA Assistant and shows the idle capture action', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;

    await expect(window).toHaveTitle(/QA Assistant/);
    const startSession = window.getByRole('button', { name: /start session/i });
    await expect(startSession).toBeVisible();
    await expectCompactBar(application, window);
    await expectActionsWithinPortrait([
      startSession,
      window.getByRole('button', { name: 'Open Workspace' }),
      window.getByRole('button', { name: 'Hide' }),
    ]);
  });

  test('presents QA Assistant as the public desktop brand', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;

    // The compact bar shows the capture status; the brand is its window title.
    await expect(window).toHaveTitle('QA Assistant');
    expect(await application.evaluate(({ app }) => app.getName())).toBe('QA Assistant');
    await expectNoLegacyBrandInVisibleCopy(window);

    const workspace = await openWorkspaceView(application, window, 'Settings');
    await expect(workspace).toHaveTitle(/QA Assistant/);
    await expect(workspace.getByText(/QA Assistant v/)).toBeVisible();
    // The workspace rail is the way out of a view: no back arrow in its header.
    await expect(workspace.getByRole('button', { name: 'Back to QA Assistant' })).toHaveCount(0);
    await expectNoLegacyBrandInVisibleCopy(workspace);

    await showWorkspaceView(workspace, 'History');
    await expect(workspace.getByRole('button', { name: 'Back to QA Assistant' })).toHaveCount(0);
    await expectNoLegacyBrandInVisibleCopy(workspace);
    await showWorkspaceView(workspace, 'Sessions');

    await clickApplicationMenuItem(application, 'Help', 'Keyboard Shortcuts');
    const shortcuts = workspace.getByRole('region', {
      name: 'Keyboard Shortcuts',
      exact: true,
    });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts.getByText('Exit QA Assistant', { exact: true })).toBeVisible();
    await expectNoLegacyBrandInVisibleCopy(workspace);
  });

  test('presents QA Assistant as the public desktop brand throughout onboarding', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ showOnboarding: true });
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = await waitForWorkspaceWindow(application);
    const wizard = await expectContainedDialog(window, 'Setup wizard');

    await expect(window.getByRole('heading', { name: 'Welcome to QA Assistant' })).toBeVisible();
    await expectNoLegacyBrandInVisibleCopy(window);
    await wizard.getByRole('button', { name: 'Get Started' }).click();
    await expect(window.getByRole('heading', { name: 'Microphone Access' })).toBeVisible();
    await expectNoLegacyBrandInVisibleCopy(window);
    await wizard.getByRole('button', { name: 'Continue' }).click();
    await expect(window.getByRole('heading', { name: 'Screen Recording' })).toBeVisible();
    await expectNoLegacyBrandInVisibleCopy(window);
    await wizard.getByRole('button', { name: 'Continue' }).click();
    await expectNoLegacyBrandInVisibleCopy(window);
    await wizard.getByRole('button', { name: /Skip for now/ }).click();
    await expectNoLegacyBrandInVisibleCopy(window);
    await wizard.getByRole('button', {
      name: /Skip — configure report generation later/,
    }).click();
    await expect(window.getByRole('heading', { name: /You're All Set!/ })).toBeVisible();
    await expectNoLegacyBrandInVisibleCopy(window);
  });

  test('caps the configured recording countdown inside the portrait window', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;
    const workspace = await openWorkspaceView(application, window, 'Settings');
    await revealSettingsSection(workspace, 'Recording');
    const countdownSetting = workspace.getByRole('combobox', {
      name: 'Countdown Before Recording',
    });
    await countdownSetting.selectOption('5');
    await expect(countdownSetting).toHaveValue('5');
    await workspace.close();
    await showPopover(application, window);
    const startAction = window.getByRole('button', { name: /start session/i });
    await expect(startAction).toBeEnabled();
    await startAction.click();

    const skipAction = window.getByRole('button', { name: /Press Esc or Space to skip/ });
    await expect(skipAction).toBeVisible({ timeout: 1_000 });
    const countdownContent = skipAction.locator('..');
    await expect(countdownContent).toHaveClass(/\bff-countdown-content\b/, { timeout: 500 });
    await expectPortraitWindow(application, window);

    const layout = await countdownContent.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        overflowY: getComputedStyle(element).overflowY,
      };
    });
    expect(layout.box.left).toBeGreaterThanOrEqual(12);
    expect(layout.box.top).toBeGreaterThanOrEqual(12);
    expect(layout.box.right).toBeLessThanOrEqual(448);
    expect(layout.box.bottom).toBeLessThanOrEqual(668);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
    expect(['auto', 'scroll']).toContain(layout.overflowY);
    expect(await seriousAccessibilityViolations(window)).toEqual([]);

    await clickApplicationMenuItem(application, 'File', 'Export...');
    const exportDialog = await expectContainedDialog(window, 'Export Feedback');
    const closeExport = exportDialog.getByRole('button', { name: 'Close export dialog' });
    await expect(closeExport).toBeFocused();
    const countdownAndExportLayers = await window.evaluate(() => {
      const countdown = document.querySelector<HTMLElement>('.ff-countdown-content')?.parentElement;
      const exportLayer = document.querySelector<HTMLElement>(
        '[data-contained-dialog-stack-index="0"]',
      );
      return {
        countdown: Number(getComputedStyle(countdown!).zIndex),
        exportDialog: Number(getComputedStyle(exportLayer!).zIndex),
      };
    });
    expect(countdownAndExportLayers.exportDialog).toBeGreaterThan(countdownAndExportLayers.countdown);
    expect(await closeExport.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return Boolean(hit && button.contains(hit));
    })).toBe(true);
    await window.keyboard.press('Space');
    await expect(exportDialog).toBeHidden();
    await window.waitForTimeout(250);
    await expect(countdownContent).toBeVisible();

    await window.keyboard.press('Escape');
    await expect(countdownContent).toBeHidden();
    await expect(startAction).toBeVisible();
    await expect(startAction).toBeFocused();
  });

  test('does not expose an unconfigured repository update channel', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;

    const helpMenuLabels = await application.evaluate(({ Menu }) => {
      const helpMenu = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Help');
      return helpMenu?.submenu?.items.map((item) => item.label).filter(Boolean) ?? [];
    });
    expect(helpMenuLabels).not.toContain('Check for Updates...');
    expect(helpMenuLabels).not.toContain('Release Notes');
    expect(helpMenuLabels).not.toContain('Report Issue...');
    expect(helpMenuLabels).not.toContain('Feature Request...');

    const workspace = await openWorkspaceView(application, window, 'Settings');
    await revealSettingsSection(workspace, 'General');
    await expect(workspace.getByText('Software Update', { exact: true })).toHaveCount(0);
    await expect(workspace.getByRole('button', { name: 'Check for Updates' })).toHaveCount(0);
  });

  test('renders Session History as a scrollable portrait surface', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = await openWorkspaceView(application, launched.mainWindow, 'History');
    await expectPortraitWindow(application, window);
    await expect(window.getByRole('dialog', { name: 'Session History' })).toHaveCount(0);
    const history = window.getByRole('region', { name: 'Session History' });
    await expectSinglePortraitScroller(window, 'Session History');
    const search = history.getByPlaceholder('Search sessions...');
    await expect(search).toBeVisible();
    await expect(history.getByRole('button', { name: /Sort:/ })).toBeVisible();
    await search.fill('temporary search');
    const clearSearch = history.getByRole('button', { name: 'Clear session search' });
    await expect(clearSearch).toBeVisible();
    await clearSearch.click();
    await expect(search).toHaveValue('');
    expect(await seriousAccessibilityViolations(window)).toEqual([]);
  });

  test('scrolls a long portrait session history @public-screenshot', async () => {
    await seedSessionHistory(harness.outputRoot, 18);
    pinPublicScreenshotEnvironment(harness);
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = await openWorkspaceView(application, launched.mainWindow, 'History');
    await setRendererTheme(window, 'light');
    await expectPortraitWindow(application, window);
    const history = window.getByRole('region', { name: 'Session History' });
    const scroller = await expectSinglePortraitScroller(window, 'Session History');
    await expect(history.getByText('18 sessions', { exact: true })).toBeVisible();
    await expect(history.getByRole('listitem')).toHaveCount(18);
    expect(await scroller.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    )).toBe(true);
    await expectStablePortraitSurface(window, 'Session History', 'light');
    await expectCompactHistoryRows(window, history);

    await expectActionsWithinPortrait([
      history.getByRole('button', { name: 'Open session' }).first(),
      history.getByRole('button', { name: 'More actions for session' }).first(),
    ]);
    await scroller.evaluate((element) => { element.scrollTop = 0; });
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
    await expectPublicPortraitScreenshot(
      window,
      'session-history.png',
      'history-workspace.png',
    );

    const newestSession = history.getByRole('listitem').filter({
      hasText: 'Checkout Preferences',
    });
    await newestSession.click();
    await expectActionsWithinPortrait([
      history.getByRole('button', { name: 'Export', exact: true }),
      history.getByRole('button', { name: 'Delete', exact: true }),
    ]);

    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const oldestSession = history.getByRole('listitem').filter({
      hasText: 'Account Recovery Flow',
    });
    await expect(oldestSession).toBeVisible();
    await oldestSession.click();
    await expect(oldestSession).toHaveAttribute('aria-current', 'true');
    const oldestOpen = oldestSession.getByRole('button', { name: 'Open session' });
    const oldestMore = oldestSession.getByRole('button', {
      name: 'More actions for session',
    });
    await expectActionsWithinPortrait([oldestOpen, oldestMore]);
    await oldestMore.click();
    const oldestMenu = window.getByRole('menu', { name: 'Session actions' });
    await expect(oldestMenu).toBeVisible();
    await expectActionsWithinPortrait([
      oldestMenu.getByRole('menuitem', { name: 'Export' }),
      oldestMenu.getByRole('menuitem', { name: 'Delete' }),
    ]);
    await expectSinglePortraitScroller(window, 'Session History');
  });

  test('contains history deletion, traps focus, and restores the selected session', async () => {
    const sourceName = `Delete-${'unbroken-session-name-'.repeat(24)}`;
    await seedPortraitSession(harness.outputRoot, {
      id: 'portrait-delete-session',
      sourceName,
    });
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = await openWorkspaceView(application, launched.mainWindow, 'History');
    await expectPortraitWindow(application, window);
    const history = window.getByRole('region', { name: 'Session History' });
    const session = history.getByRole('listitem').filter({ hasText: sourceName });
    await expect(session).toBeVisible();
    await session.click();
    await session.focus();
    await window.keyboard.press('Delete');

    let confirmation = await expectContainedDialog(window, /Delete 1 session/);
    const cancel = confirmation.getByRole('button', { name: 'Cancel' });
    const deleteAction = confirmation.getByRole('button', { name: 'Delete', exact: true });
    await expect(cancel).toBeFocused();
    await window.getByPlaceholder('Search sessions...').focus();
    await expect(cancel).toBeFocused();
    await cancel.focus();
    await window.keyboard.press('Shift+Tab');
    await expect(deleteAction).toBeFocused();
    await window.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    expect(await seriousAccessibilityViolations(window)).toEqual([]);

    await window.keyboard.press('Escape');
    await expect(confirmation).toBeHidden();
    await expect(session).toBeFocused();

    await window.keyboard.press('Delete');
    confirmation = await expectContainedDialog(window, /Delete 1 session/);
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirmation).toBeHidden();
    await expect(session).toHaveCount(0);
  });

  test('edits a saved session in the workspace and writes the changes to disk', async () => {
    const sessionId = 'workspace-edit-session';
    const sessionDir = join(harness.outputRoot, sessionId);
    const screenshotPath = join(sessionDir, 'screenshots', 'fb-001.png');
    const originalText = 'The save button stays grey after the form is valid.';
    await mkdir(join(sessionDir, 'screenshots'), { recursive: true });
    await writeFile(screenshotPath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ));
    await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
      sessionId,
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_030_000,
      itemCount: 1,
      screenshotCount: 1,
      source: { id: 'window:workspace-edit', name: 'Checkout Form' },
      environment: { os: 'test', version: '1' },
      reviewFeedbackItems: [{
        id: 'item-1',
        transcription: originalText,
        timestamp: 4_000,
        category: 'Bug',
        severity: 'High',
        reviewItemKind: 'feedback',
        screenshots: [{ id: 'shot-1', timestamp: 4_000, imagePath: screenshotPath, width: 1, height: 1 }],
      }],
    }), 'utf8');
    await writeFile(join(sessionDir, 'feedback-report.md'), `# Checkout Form\n\n${originalText}\n`, 'utf8');

    const launched = await launchApplication(harness);
    application = launched.application;
    const workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    await workspace.getByRole('button', { name: /Checkout Form/ }).click();
    await workspace.getByRole('button', { name: 'Edit', exact: true }).click();

    const thumbnail = workspace.locator('button[title="Click to view full size"] img').first();
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

    await workspace.locator('p').filter({ hasText: originalText }).first().dblclick();
    const editedText = 'Edited in the workspace: the save button never enables.';
    const editor = workspace.getByPlaceholder('Enter feedback text...');
    await editor.fill(editedText);
    await editor.press('Enter');
    await expect(workspace.getByText('Unsaved changes', { exact: true })).toBeVisible();
    const save = workspace.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    await expect.poll(async () => (await readFile(join(sessionDir, 'feedback-report.md'), 'utf8'))
      .includes(editedText)).toBe(true);
    await expect(save).toBeDisabled();

    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      reviewFeedbackItems: Array<{ transcription: string; screenshots: Array<{ imagePath: string }> }>;
    };
    expect(metadata.reviewFeedbackItems[0].transcription).toBe(editedText);
    expect(metadata.reviewFeedbackItems[0].screenshots[0].imagePath).toBe(screenshotPath);

    await workspace.getByRole('button', { name: 'Back to the report' }).click();
    await expect(workspace.getByLabel('Formatted report')).toContainText(editedText);
    const reportView = workspace.getByRole('group', { name: 'Report view' });
    await reportView.getByRole('button', { name: 'Markdown' }).click();
    await expect(workspace.locator('pre.ws-report')).toContainText(editedText);
    await reportView.getByRole('button', { name: 'Formatted' }).click();
    await expect(workspace.getByLabel('Formatted report')).toBeVisible();
    expect(await seriousAccessibilityViolations(workspace)).toEqual([]);
  });

  test('sets, filters and keeps the workflow status of saved sessions across a relaunch', async () => {
    const billingDir = await seedPortraitSession(harness.outputRoot, {
      id: 'status-billing',
      sourceName: 'Billing Summary',
    });
    await seedPortraitSession(harness.outputRoot, {
      id: 'status-search',
      sourceName: 'Search Results',
    });

    let launched = await launchApplication(harness);
    application = launched.application;
    let workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    let sidebar = workspace.locator('aside[aria-label="Sessions"]');
    const billingItem = () => sidebar.getByRole('button', { name: /Billing Summary/ });
    const searchItem = () => sidebar.getByRole('button', { name: /Search Results/ });

    // Sessions saved before statuses existed read as To triage.
    await expect(billingItem()).toContainText('To triage');
    await expect(searchItem()).toContainText('To triage');

    await billingItem().click();
    await workspace.getByRole('combobox', { name: 'Session status' }).selectOption('done');
    await expect(billingItem()).toContainText('Done');
    await expect.poll(async () => (JSON.parse(
      await readFile(join(billingDir, 'metadata.json'), 'utf8'),
    ) as { status?: string }).status).toBe('done');

    const filter = () => workspace.getByRole('combobox', { name: 'Filter by status' });
    await filter().selectOption('done');
    await expect(billingItem()).toBeVisible();
    await expect(searchItem()).toHaveCount(0);
    await filter().selectOption('triage');
    await expect(searchItem()).toBeVisible();
    await expect(billingItem()).toHaveCount(0);
    expect(await seriousAccessibilityViolations(workspace)).toEqual([]);

    await application.close();
    application = null;
    launched = await launchApplication(harness);
    application = launched.application;
    workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    sidebar = workspace.locator('aside[aria-label="Sessions"]');
    await expect(billingItem()).toContainText('Done');
    await filter().selectOption('done');
    await expect(billingItem()).toBeVisible();
    await expect(searchItem()).toHaveCount(0);
  });

  test('exports selected sessions into one Markdown file for an agent and copies its path', async () => {
    const levelDir = await seedPortraitSession(harness.outputRoot, {
      id: 'agent-export-level',
      sourceName: 'Level Two',
    });
    await mkdir(join(levelDir, 'screenshots'), { recursive: true });
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3366cc' } })
      .png()
      .toFile(join(levelDir, 'screenshots', 'fb-001.png'));
    await writeFile(
      join(levelDir, 'feedback-report.md'),
      '# Level Two\n\n## Item 1\n\n![Jump](./screenshots/fb-001.png)\n',
      'utf8',
    );
    await seedPortraitSession(harness.outputRoot, {
      id: 'agent-export-menu',
      sourceName: 'Main Menu',
    });
    await seedPortraitSession(harness.outputRoot, {
      id: 'agent-export-skipped',
      sourceName: 'Skipped Session',
    });

    const launched = await launchApplication(harness);
    application = launched.application;
    const workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    const sidebar = workspace.locator('aside[aria-label="Sessions"]');

    await sidebar.getByRole('checkbox', { name: 'Select Level Two for export' }).check();
    await sidebar.getByRole('checkbox', { name: 'Select Main Menu for export' }).check();
    const selection = workspace.locator('footer[aria-label="Export selection"]');
    await expect(selection).toContainText('2 selected');
    expect(await seriousAccessibilityViolations(workspace)).toEqual([]);
    await selection.getByRole('button', { name: 'Export for Agent' }).click();
    await expect(workspace.getByRole('status')).toContainText('2 sessions exported for an agent');

    const exportPath = await application.evaluate(({ clipboard }) => clipboard.readText());
    expect(exportPath).toMatch(/[\\/]exports[\\/]agent-export-[^\\/]+\.md$/);
    const markdown = await readFile(exportPath, 'utf8');
    expect(markdown).toContain('## Session 1: Level Two');
    expect(markdown).toContain('## Session 2: Main Menu');
    expect(markdown).not.toContain('Skipped Session');
    // The screenshot link is an absolute path that exists on disk.
    const screenshot = /!\[Jump\]\(([^)]+)\)/.exec(markdown)?.[1] ?? '';
    expect(resolve(screenshot)).toBe(screenshot);
    expect(await realpath(screenshot)).toBe(await realpath(join(levelDir, 'screenshots', 'fb-001.png')));

    // One session from the header button.
    await sidebar.getByRole('button', { name: /Skipped Session/ }).click();
    await workspace.locator('.ws-main__header').getByRole('button', { name: 'Export for Agent' }).click();
    await expect(workspace.getByRole('status')).toContainText('1 session exported for an agent');
    const singlePath = await application.evaluate(({ clipboard }) => clipboard.readText());
    expect(singlePath).not.toBe(exportPath);
    const single = await readFile(singlePath, 'utf8');
    expect(single).toContain('## Session 1: Skipped Session');
    expect(single).not.toContain('Level Two');
  });

  test('deletes sessions from the workspace after a confirmation', async () => {
    const keptDir = await seedPortraitSession(harness.outputRoot, { id: 'delete-kept', sourceName: 'Kept Session' });
    const firstDir = await seedPortraitSession(harness.outputRoot, { id: 'delete-first', sourceName: 'First Gone' });
    const secondDir = await seedPortraitSession(harness.outputRoot, { id: 'delete-second', sourceName: 'Second Gone' });

    const launched = await launchApplication(harness);
    application = launched.application;
    const workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    const sidebar = workspace.locator('aside[aria-label="Sessions"]');

    await sidebar.getByRole('checkbox', { name: 'Select First Gone for export' }).check();
    await sidebar.getByRole('checkbox', { name: 'Select Second Gone for export' }).check();
    const selection = workspace.locator('footer[aria-label="Export selection"]');
    await selection.getByRole('button', { name: 'Delete Selected' }).click();
    const dialog = workspace.getByRole('dialog', { name: 'Delete 2 sessions?' });
    await expect(dialog).toBeVisible();
    expect(await seriousAccessibilityViolations(workspace)).toEqual([]);

    // Cancel keeps everything.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(stat(firstDir)).resolves.toBeTruthy();

    await selection.getByRole('button', { name: 'Delete Selected' }).click();
    await workspace.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(workspace.getByRole('status')).toContainText('2 sessions deleted');
    await expect(sidebar.getByRole('button', { name: /First Gone/ })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: /Second Gone/ })).toHaveCount(0);
    await expect(selection).toBeHidden();
    await expect(stat(firstDir)).rejects.toThrow();
    await expect(stat(secondDir)).rejects.toThrow();

    // One session from the header button.
    await sidebar.getByRole('button', { name: /Kept Session/ }).click();
    await workspace.locator('.ws-main__header').getByRole('button', { name: 'Delete' }).click();
    await workspace.getByRole('dialog', { name: 'Delete this session?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(workspace.getByRole('status')).toContainText('1 session deleted');
    await expect(stat(keptDir)).rejects.toThrow();
  });

  test('keeps sessions saved before review items were kept read-only', async () => {
    await seedPortraitSession(harness.outputRoot, {
      id: 'workspace-legacy-session',
      sourceName: 'Legacy Session',
    });
    const launched = await launchApplication(harness);
    application = launched.application;
    const workspace = await openWorkspaceSurface(application, () =>
      launched.mainWindow.getByRole('button', { name: 'Open Workspace' }).click());
    await showWorkspaceView(workspace, 'Sessions');
    await workspace.getByRole('button', { name: /Legacy Session/ }).click();
    await expect(workspace.getByLabel('Formatted report')).toContainText('Legacy Session');
    await expect(workspace.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
  });

  test('opens Export in the popover without touching the workspace History selection', async () => {
    await seedPortraitSession(harness.outputRoot, {
      id: 'history-shortcut-first',
      sourceName: 'History Shortcut First',
    });
    await seedPortraitSession(harness.outputRoot, {
      id: 'history-shortcut-second',
      sourceName: 'History Shortcut Second',
    });
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;
    const window = await openWorkspaceView(application, popover, 'History');
    const history = window.getByRole('region', { name: 'Session History' });
    const rows = history.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    const first = rows.first();
    const second = rows.nth(1);
    await first.click();
    await first.focus();
    await expect(first).toHaveAttribute('aria-current', 'true');
    await expect(history.getByText('1 selected', { exact: true })).toBeVisible();

    await showPopover(application, popover);
    await clickApplicationMenuItem(application, 'File', 'Export...');
    const exportDialog = await expectContainedDialog(popover, 'Export Feedback');
    await expect(exportDialog).toBeVisible();
    await expect(window.getByRole('dialog', { name: 'Export Feedback' })).toHaveCount(0);
    await expect(first).toHaveAttribute('aria-current', 'true');
    await expect(second).not.toHaveAttribute('aria-current', 'true');
    await expect(history.getByText('1 selected', { exact: true })).toBeVisible();
    await expect(window.getByRole('dialog', { name: /Delete .* session/ })).toHaveCount(0);
  });

  test('restores More-action deletion focus on cancel, Escape, surviving rows, and empty history', async () => {
    await seedPortraitSession(harness.outputRoot, {
      id: 'delete-focus-first',
      sourceName: 'Delete Focus First',
    });
    await seedPortraitSession(harness.outputRoot, {
      id: 'delete-focus-second',
      sourceName: 'Delete Focus Second',
    });
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = await openWorkspaceView(application, launched.mainWindow, 'History');
    const history = window.getByRole('region', { name: 'Session History' });
    const first = history.getByRole('listitem').filter({ hasText: 'Delete Focus First' });
    const second = history.getByRole('listitem').filter({ hasText: 'Delete Focus Second' });

    const openDeleteFromMore = async (row: Locator): Promise<Locator> => {
      const trigger = row.getByRole('button', { name: 'More actions for session' });
      await trigger.click();
      await window.getByRole('menu', { name: 'Session actions' })
        .getByRole('menuitem', { name: 'Delete' }).click();
      return trigger;
    };

    let firstTrigger = await openDeleteFromMore(first);
    let confirmation = await expectContainedDialog(window, /Delete 1 session/);
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmation).toBeHidden();
    await expect(firstTrigger).toBeFocused();

    firstTrigger = await openDeleteFromMore(first);
    confirmation = await expectContainedDialog(window, /Delete 1 session/);
    await window.keyboard.press('Escape');
    await expect(confirmation).toBeHidden();
    await expect(firstTrigger).toBeFocused();

    await openDeleteFromMore(first);
    confirmation = await expectContainedDialog(window, /Delete 1 session/);
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(first).toHaveCount(0);
    await expect(second).toBeFocused();

    await openDeleteFromMore(second);
    confirmation = await expectContainedDialog(window, /Delete 1 session/);
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(second).toHaveCount(0);
    await expect(history.getByPlaceholder('Search sessions...')).toBeFocused();
  });

  test('blocks renderer-initiated navigation away from the trusted application page', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;
    await expect(window.getByRole('button', { name: /start session/i })).toBeVisible();
    const trustedUrl = window.url();

    await window.evaluate(() => {
      window.location.assign('https://navigation-should-be-blocked.invalid/');
    });
    await window.waitForTimeout(300);

    const guardedState = await application.evaluate(async ({ BrowserWindow }, expectedUrl) => {
      const guardedWindow = BrowserWindow.getAllWindows()
        .find((candidate) => candidate.webContents.getURL() === expectedUrl);
      if (!guardedWindow) return null;
      return {
        url: guardedWindow.webContents.getURL(),
        title: guardedWindow.webContents.getTitle(),
        hasStartAction: await guardedWindow.webContents.executeJavaScript(
          `document.body?.textContent?.toLowerCase().includes('start session') === true`,
        ),
      };
    }, trustedUrl);
    expect(guardedState).toEqual({
      url: trustedUrl,
      title: 'QA Assistant',
      hasStartAction: true,
    });
  });

  test('guides first-run users through multi-issue annotation and remembers completion @public-screenshot', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ showOnboarding: true });
    pinPublicScreenshotEnvironment(harness);
    let launched = await launchApplication(harness);
    application = launched.application;
    let window = await waitForWorkspaceWindow(application);

    await expectPortraitWindow(application, window);
    const wizard = await expectContainedDialog(window, 'Setup wizard');
    const expectWizardRegions = async (actionName: string | RegExp): Promise<void> => {
      await expect(wizard.locator('.ff-contained-dialog__body')).toHaveCount(1);
      const actions = wizard.locator('.ff-contained-dialog__actions');
      await expect(actions).toHaveCount(1);
      await expect(actions.getByRole('button', { name: actionName })).toBeVisible();
    };
    const expectWizardA11yInBothThemes = async (): Promise<void> => {
      for (const theme of ['dark', 'light'] as const) {
        await window.evaluate(async (nextTheme) => {
          await window.markuprx.settings.set('theme', nextTheme);
          window.dispatchEvent(new CustomEvent('markuprx:settings-updated', {
            detail: { type: 'appearance' },
          }));
        }, theme);
        await expect(window.locator('html')).toHaveAttribute('data-theme', theme);
        await window.waitForTimeout(500);
        expect(await seriousAccessibilityViolations(window)).toEqual([]);
      }
    };
    await expectWizardRegions('Get Started');
    const welcomeHeading = window.getByRole('heading', { name: 'Welcome to QA Assistant' });
    await expect(welcomeHeading).toBeVisible();
    await expect.poll(() => welcomeHeading.evaluate((element) =>
      getComputedStyle(element.parentElement!).opacity)).toBe('1');
    const getStarted = wizard.getByRole('button', { name: 'Get Started' });
    const skipSetup = wizard.getByRole('button', { name: 'Skip setup' });
    await expect(getStarted).toBeFocused();
    await getStarted.focus();
    await window.keyboard.press('Shift+Tab');
    await expect(skipSetup).toBeFocused();
    await window.keyboard.press('Tab');
    await expect(getStarted).toBeFocused();
    await expectWizardA11yInBothThemes();
    await expectActionsWithinPortrait([skipSetup, getStarted]);
    await setRendererTheme(window, 'light');
    const onboardingScroller = await expectSingleContainedDialogScroller(wizard);
    await onboardingScroller.evaluate((element) => { element.scrollTop = 0; });
    await expect.poll(() => onboardingScroller.evaluate((element) => element.scrollTop)).toBe(0);
    await expectPublicPortraitScreenshot(window, 'onboarding.png', 'onboarding-workspace.png');

    await getStarted.click();
    await expect(window.getByRole('heading', { name: 'Microphone Access' })).toBeVisible();
    await expectWizardRegions('Continue');
    let progress = wizard.getByRole('list', { name: 'Setup progress' });
    await expect(progress.getByRole('listitem')).toHaveCount(4);
    await expect(progress.getByRole('listitem').filter({ hasText: 'Microphone access' }))
      .toHaveAttribute('aria-current', 'step');
    await expectWizardA11yInBothThemes();
    await window.getByRole('button', { name: 'Continue' }).click();
    await expect(window.getByRole('heading', { name: 'Screen Recording' })).toBeVisible();
    await expectWizardRegions('Continue');
    progress = wizard.getByRole('list', { name: 'Setup progress' });
    await expect(progress.getByRole('listitem').filter({ hasText: 'Screen recording' }))
      .toHaveAttribute('aria-current', 'step');
    await expectWizardA11yInBothThemes();
    await window.getByRole('button', { name: 'Continue' }).click();
    await expectWizardRegions(/Skip for now/);
    progress = wizard.getByRole('list', { name: 'Setup progress' });
    await expect(progress.getByRole('listitem').filter({ hasText: 'OpenAI API key' }))
      .toHaveAttribute('aria-current', 'step');
    const openAiHelp = wizard.getByRole('link', { name: 'platform.openai.com' });
    await expect(openAiHelp).toHaveCSS('text-decoration-line', 'underline');
    await expectWizardA11yInBothThemes();
    await window.getByRole('button', { name: /Skip for now/ }).click();
    await expectWizardRegions(/Skip — configure report generation later/);
    progress = wizard.getByRole('list', { name: 'Setup progress' });
    await expect(progress.getByRole('listitem').filter({ hasText: 'Report generation' }))
      .toHaveAttribute('aria-current', 'step');
    const anthropicHelp = wizard.getByRole('link', { name: 'console.anthropic.com' });
    await expect(anthropicHelp).toHaveCSS('text-decoration-line', 'underline');
    await expectWizardA11yInBothThemes();
    await window.getByRole('button', { name: /Skip — configure report generation later/ }).click();

    await expect(window.getByRole('heading', { name: /You're All Set!/ })).toBeVisible();
    await expectWizardRegions('Start Your First Recording');
    const annotationModifier = process.platform === 'darwin' ? 'Command \\(⌘\\)' : 'Control \\(Ctrl\\)';
    await expect(window.getByText(new RegExp(`Hold ${annotationModifier} and drag to mark the current screen`)))
      .toBeVisible();
    await expect(window.getByText(/click normally to save and clear that issue/)).toBeVisible();
    await expect(window.getByText(/as many separate issues as you need/)).toBeVisible();
    await expect(window.getByText('Each issue keeps its matching narration and screenshot'))
      .toBeVisible();
    await window.waitForTimeout(500);
    await expectWizardA11yInBothThemes();

    await window.getByRole('button', { name: 'Start Your First Recording' }).click();
    await expect(wizard).toBeHidden();
    await expect.poll(() => window.evaluate(() => window.markuprx.settings.get('hasCompletedOnboarding')))
      .toBe(true);
    await application.close();
    application = null;

    launched = await launchApplication(harness);
    application = launched.application;
    window = launched.mainWindow;
    await expect(window.getByRole('button', { name: /start session/i })).toBeVisible();
    await window.waitForTimeout(500);
    expect(application.windows().filter(isWorkspacePage)).toHaveLength(0);
  });

  test('keeps focus in the contained dialog of each window when onboarding and Export are open', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ showOnboarding: true });
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;
    const workspace = await waitForWorkspaceWindow(application);

    const wizard = await expectContainedDialog(workspace, 'Setup wizard');
    const getStarted = wizard.getByRole('button', { name: 'Get Started' });
    await expect(getStarted).toBeFocused();
    await expect(wizard.locator('..')).toHaveAttribute('data-contained-dialog-stack-index', '0');
    await expect(wizard.locator('..')).toHaveCSS('z-index', '200');

    await showPopover(application, popover);
    await clickApplicationMenuItem(application, 'File', 'Export...');
    const exportDialog = await expectContainedDialog(popover, 'Export Feedback');
    const closeExport = exportDialog.getByRole('button', { name: 'Close export dialog' });
    await expect(closeExport).toBeFocused();
    await expect(exportDialog.locator('..')).toHaveAttribute('data-contained-dialog-stack-index', '0');
    await expect(exportDialog.locator('..')).toHaveCSS('z-index', '200');

    const startAction = popover.getByRole('button', { name: /start session/i });
    await startAction.focus();
    await expect(closeExport).toBeFocused();
    await popover.keyboard.press('Escape');
    await expect(exportDialog).toBeHidden();

    const navigation = workspace.getByRole('navigation', { name: 'Workspace' });
    await navigation.getByRole('button', { name: 'History', exact: true }).focus();
    await expect(getStarted).toBeFocused();
    await expect(wizard).toBeVisible();
  });

  test('contains Export, explains the no-session state, and restores focus on close', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;
    const startAction = window.getByRole('button', { name: /start session/i });
    await startAction.focus();

    await clickApplicationMenuItem(application, 'File', 'Export...');
    await expectPortraitWindow(application, window);
    const exportDialog = await expectContainedDialog(window, 'Export Feedback');
    const closeButton = exportDialog.getByRole('button', { name: 'Close export dialog' });
    const exportButton = exportDialog.getByRole('button', { name: /Export as/ });
    await expect(closeButton).toBeFocused();
    await expect(exportButton).toBeVisible();
    await expect(exportButton).toBeDisabled();
    await expect(exportDialog.getByRole('alert')).toContainText(
      'Complete a feedback session before exporting',
    );

    const projectName = exportDialog.getByRole('textbox', { name: 'Project Name' });
    await startAction.focus();
    await expect(closeButton).toBeFocused();
    await projectName.focus();
    await projectName.evaluate((element) => element.setAttribute('disabled', ''));
    await expect(closeButton).toBeFocused();
    await projectName.evaluate((element) => element.removeAttribute('disabled'));
    await projectName.focus();
    await projectName.evaluate((element) => {
      (element as HTMLElement).style.visibility = 'hidden';
    });
    await expect(closeButton).toBeFocused();
    await exportDialog.locator('#markuprx-export-project-name').evaluate((element) => {
      (element as HTMLElement).style.visibility = '';
    });
    await projectName.fill(`portrait-${'unbroken-export-name-'.repeat(32)}`);
    expect(await exportDialog.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);

    await exportDialog.evaluate((element) => {
      const displayNoneContainer = document.createElement('div');
      displayNoneContainer.dataset.dialogDecoy = 'true';
      displayNoneContainer.style.display = 'none';
      const displayNone = document.createElement('button');
      displayNone.type = 'button';
      displayNone.textContent = 'Display none focus decoy';
      displayNoneContainer.append(displayNone);

      const inertContainer = document.createElement('div');
      inertContainer.dataset.dialogDecoy = 'true';
      inertContainer.setAttribute('inert', '');
      const inert = document.createElement('button');
      inert.type = 'button';
      inert.textContent = 'Inert focus decoy';
      inertContainer.append(inert);

      const ariaHiddenContainer = document.createElement('div');
      ariaHiddenContainer.dataset.dialogDecoy = 'true';
      ariaHiddenContainer.setAttribute('aria-hidden', 'true');
      const ariaHidden = document.createElement('button');
      ariaHidden.type = 'button';
      ariaHidden.textContent = 'ARIA hidden focus decoy';
      ariaHiddenContainer.append(ariaHidden);

      const dynamic = document.createElement('button');
      dynamic.type = 'button';
      dynamic.dataset.dialogDynamicControl = 'true';
      dynamic.textContent = 'Dynamic final action';

      element.append(displayNoneContainer, inertContainer, ariaHiddenContainer, dynamic);
    });
    const dynamicAction = exportDialog.locator('[data-dialog-dynamic-control="true"]');
    await dynamicAction.focus();
    await window.keyboard.press('Tab');
    await expect(closeButton).toBeFocused();
    await dynamicAction.evaluate((element) => element.remove());
    await closeButton.focus();
    await window.keyboard.press('Shift+Tab');
    await expect(exportDialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await exportDialog.evaluate((element) => {
      element.querySelectorAll('[data-dialog-decoy="true"]')
        .forEach((decoy) => decoy.remove());
    });
    expect(await seriousAccessibilityViolations(window)).toEqual([]);

    await window.keyboard.press('Escape');
    await expect(exportDialog).toBeHidden();
    await expect(startAction).toBeFocused();
  });

  test('exports a genuine completed evidence session through the native File menu', async () => {
    test.setTimeout(120_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    const ordinaryEvidence = 'The general checkout feedback keeps this exact narration.';
    const markedEvidence = 'The marked checkout evidence keeps this exact narration.';
    await input.next();
    expect(await mainWindow.evaluate(() => window.markuprx.capture.manualScreenshot()))
      .toEqual({ success: true });
    await expect(mainWindow.getByText('+1', { exact: true })).toBeVisible();
    expect(await mainWindow.evaluate(async ({ text, recordedAt }) => {
      if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
      return window.markuprx.e2e.injectTranscript(text, recordedAt);
    }, { text: ordinaryEvidence, recordedAt: Date.now() })).toEqual({ success: true });
    await mainWindow.waitForTimeout(500);
    await drawAndCommitIssue({
      annotation,
      mainWindow,
      input,
      ordinal: 1,
      tool: 'Circle',
      color: '#ffcc00',
      comment: markedEvidence,
    });

    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
      .toBeVisible({ timeout: 60_000 });
    const canonicalOutputRoot = await realpath(harness.outputRoot);
    const exportArtifact = async (options: {
      format: 'Markdown' | 'PDF' | 'HTML' | 'JSON';
      includeImages?: boolean;
      theme?: 'Dark' | 'Light';
      projectName: string;
    }): Promise<string> => {
      await clickApplicationMenuItem(application!, 'File', 'Export...');
      const dialog = await expectContainedDialog(mainWindow, 'Export Feedback');
      if (options.format !== 'Markdown') {
        await dialog.getByRole('button', { name: new RegExp(`^${options.format}`) }).click();
      }
      await dialog.getByRole('textbox', { name: 'Project Name' }).fill(options.projectName);
      if (options.theme) {
        await dialog.getByRole('button', { name: options.theme, exact: true }).click();
      }
      if (options.includeImages === false && options.format !== 'JSON') {
        await dialog.getByRole('button', { name: 'Include images' }).click();
      }
      if (options.format === 'PDF') {
        const preview = dialog.getByLabel('PDF export preview');
        if (options.includeImages === false) {
          await expect(preview).toContainText('Screenshots excluded');
          await expect(preview).not.toContainText('Embedded screenshots');
        } else {
          await expect(preview).toContainText('Embedded screenshots');
        }
      }
      const action = dialog.getByRole('button', { name: `Export as ${options.format}` });
      await expect(action).toBeEnabled();
      await action.click();
      const success = dialog.getByRole('status');
      await expect(success).toContainText('Exported to', { timeout: 30_000 });
      const artifactPath = (await success.locator('code').textContent())?.trim() ?? '';
      expect(artifactPath).not.toBe('');
      expect(relative(canonicalOutputRoot, artifactPath)).toMatch(/^exports\//);
      expect(relative(canonicalOutputRoot, artifactPath)).not.toContain('..');
      expect(await stat(artifactPath)).toMatchObject({ isFile: expect.any(Function) });
      expect((await stat(artifactPath)).isFile()).toBe(true);
      expect(dirname(relative(canonicalOutputRoot, artifactPath)))
        .toMatch(/^exports\/public-checkout-audit-/);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      return artifactPath;
    };

    const htmlWithImagesPath = await exportArtifact({
      format: 'HTML',
      includeImages: true,
      theme: 'Light',
      projectName: 'Public Checkout Audit HTML Images',
    });
    const htmlWithImages = await readFile(htmlWithImagesPath, 'utf8');
    expect(htmlWithImages).toContain('<h1>Public Checkout Audit HTML Images Feedback Report</h1>');
    expect(htmlWithImages).toContain(ordinaryEvidence);
    expect(htmlWithImages).toContain(markedEvidence);
    expect(htmlWithImages).toContain('<meta name="theme-color" content="#ffffff">');
    const htmlEmbeds = [...htmlWithImages.matchAll(/<img src="data:image\/png;base64,([^"]+)"/g)]
      .map((match) => match[1]);
    expect(htmlEmbeds.length).toBeGreaterThanOrEqual(1);
    expect(htmlWithImages).not.toContain('Screenshot not available');
    for (const embed of htmlEmbeds) {
      expect((await sharp(Buffer.from(embed, 'base64')).metadata()).format).toBe('png');
    }

    const htmlWithoutImagesPath = await exportArtifact({
      format: 'HTML',
      includeImages: false,
      theme: 'Dark',
      projectName: 'Public Checkout Audit HTML Text',
    });
    const htmlWithoutImages = await readFile(htmlWithoutImagesPath, 'utf8');
    expect(htmlWithoutImages).toContain(ordinaryEvidence);
    expect(htmlWithoutImages).toContain(markedEvidence);
    expect(htmlWithoutImages).not.toContain('<img src="data:image/');
    expect(htmlWithoutImages).toContain('0 screenshots');

    const markdownWithImagesPath = await exportArtifact({
      format: 'Markdown',
      includeImages: true,
      projectName: 'Public Checkout Audit Markdown Images',
    });
    const markdownWithImages = await readFile(markdownWithImagesPath, 'utf8');
    const markdownReferences = [...markdownWithImages.matchAll(/!\[[^\]]+\]\(([^)]+)\)/g)]
      .map((match) => match[1]);
    expect(markdownWithImages).toContain(ordinaryEvidence);
    expect(markdownWithImages).toContain(markedEvidence);
    expect(markdownReferences.length).toBeGreaterThanOrEqual(1);
    for (const reference of markdownReferences) {
      expect(reference).toMatch(/^\.\/assets\/fb-\d{3}(?:-\d+)?\.png$/);
      const imagePath = resolve(dirname(markdownWithImagesPath), reference);
      expect(relative(dirname(markdownWithImagesPath), imagePath)).toMatch(/^assets\//);
      expect((await sharp(imagePath).metadata()).format).toBe('png');
    }

    const markdownWithoutImagesPath = await exportArtifact({
      format: 'Markdown',
      includeImages: false,
      projectName: 'Public Checkout Audit Markdown Text',
    });
    const markdownWithoutImages = await readFile(markdownWithoutImagesPath, 'utf8');
    expect(markdownWithoutImages).toContain('Screenshots: 0');
    expect(markdownWithoutImages).not.toMatch(/!\[[^\]]+\]\([^)]+\)/);
    expect(markdownWithoutImages).toContain('Screenshots were excluded from this export.');

    const jsonPath = await exportArtifact({
      format: 'JSON',
      projectName: 'Public Checkout Audit JSON',
    });
    const jsonText = await readFile(jsonPath, 'utf8');
    const json = JSON.parse(jsonText) as {
      session: { items: Array<{ screenshots: Array<{ base64?: string }> }> };
      summary: { screenshotCount: number };
    };
    expect(json.summary.screenshotCount).toBe(markdownReferences.length);
    expect(json.session.items.flatMap((item) => item.screenshots))
      .not.toContainEqual(expect.objectContaining({ base64: expect.anything() }));
    expect(jsonText).not.toContain('data:image/');

    const pdfWithImagesPath = await exportArtifact({
      format: 'PDF',
      includeImages: true,
      theme: 'Light',
      projectName: 'Public Checkout Audit PDF Images',
    });
    const pdfWithoutImagesPath = await exportArtifact({
      format: 'PDF',
      includeImages: false,
      theme: 'Light',
      projectName: 'Public Checkout Audit PDF Text',
    });
    const pdfWithImages = await readFile(pdfWithImagesPath);
    const pdfWithoutImages = await readFile(pdfWithoutImagesPath);
    expect(pdfWithImages.subarray(0, 4).toString('ascii')).toBe('%PDF');
    expect(pdfWithoutImages.subarray(0, 4).toString('ascii')).toBe('%PDF');
    expect(pdfWithImages.length).toBeGreaterThan(pdfWithoutImages.length);
  });

  test('keeps Export guarded and retryable through delayed IPC failures', async () => {
    test.setTimeout(90_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    await selectDeterministicWindow(application, mainWindow);
    expect(await mainWindow.evaluate(async () => {
      if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
      return window.markuprx.e2e.injectTranscript(
        'A completed transcript makes the export dialog actionable.',
        Date.now(),
      );
    })).toEqual({ success: true });
    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
      .toBeVisible({ timeout: 60_000 });

    await application.evaluate(({ ipcMain }, channel) => {
      (globalThis as typeof globalThis & { __markuprxExportCalls?: number })
        .__markuprxExportCalls = 0;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async () => {
        const state = globalThis as typeof globalThis & { __markuprxExportCalls?: number };
        state.__markuprxExportCalls = (state.__markuprxExportCalls ?? 0) + 1;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 650));
        return { success: false, status: 'error', error: 'Injected export rejection.' };
      });
    }, 'markuprx:output:export');

    await clickApplicationMenuItem(application, 'File', 'Export...');
    const dialog = await expectContainedDialog(mainWindow, 'Export Feedback');
    const exportAction = dialog.getByRole('button', { name: 'Export as Markdown' });
    const closeAction = dialog.getByRole('button', { name: 'Close export dialog' });
    const cancelAction = dialog.getByRole('button', { name: 'Cancel' });
    await exportAction.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(dialog.getByRole('button', { name: 'Exporting...' })).toBeDisabled();
    await expect(closeAction).toBeDisabled();
    await expect(cancelAction).toBeDisabled();
    await dialog.locator('..').evaluate((layer) => (layer as HTMLElement).click());
    await mainWindow.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText('Injected export rejection.');
    await expect(dialog.getByRole('button', { name: 'Retry Export as Markdown' })).toBeEnabled();
    expect(await application.evaluate(() => (
      globalThis as typeof globalThis & { __markuprxExportCalls?: number }
    ).__markuprxExportCalls)).toBe(1);

    await application.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({
        success: true,
        status: 'success',
        path: `/test/${'long-export-path-'.repeat(30)}report.md`,
        format: 'markdown',
      }));
    }, 'markuprx:output:export');
    await dialog.getByRole('button', { name: 'Retry Export as Markdown' }).click();
    await expect(dialog.getByRole('status')).toContainText('long-export-path-');

    await application.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async () => {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 350));
        return { success: false, status: 'error', error: 'Retry remains open.' };
      });
    }, 'markuprx:output:export');
    await dialog.getByRole('button', { name: 'Exported!' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Retry remains open.');
    await mainWindow.waitForTimeout(2_300);
    await expect(dialog).toBeVisible();
  });

  test('keeps a stale export operation from surviving recovery into a newer dialog', async () => {
    test.setTimeout(90_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    await selectDeterministicWindow(application, mainWindow);
    expect(await mainWindow.evaluate(async () => window.markuprx.e2e?.injectTranscript(
      'A completed session drives the recovery export race.',
      Date.now(),
    ))).toEqual({ success: true });
    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
      .toBeVisible({ timeout: 60_000 });

    await application.evaluate(({ ipcMain }, channel) => {
      const state = globalThis as typeof globalThis & {
        __markuprxPendingExport?: {
          calls: number;
          resolvers: Array<(value: unknown) => void>;
        };
      };
      state.__markuprxPendingExport = { calls: 0, resolvers: [] };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        state.__markuprxPendingExport!.calls += 1;
        return new Promise((resolveExport) => {
          state.__markuprxPendingExport!.resolvers.push(resolveExport);
        });
      });
    }, 'markuprx:output:export');

    await clickApplicationMenuItem(application, 'File', 'Export...');
    const firstDialog = await expectContainedDialog(mainWindow, 'Export Feedback');
    await firstDialog.getByRole('button', { name: 'Export as Markdown' }).click();
    await expect(firstDialog.getByRole('button', { name: 'Exporting...' })).toBeDisabled();

    await application.evaluate(({ BrowserWindow }, payload) => {
      const target = BrowserWindow.getAllWindows()
        .find((candidate) => candidate.webContents.getURL() === payload.url);
      if (!target) throw new Error('Main renderer window not found.');
      target.webContents.send('markuprx:crash-recovery:found', {
        session: payload.session,
      });
    }, {
      url: mainWindow.url(),
      session: {
        id: 'injected-recovery-export-race',
        startTime: Date.now() - 10_000,
        lastSaveTime: Date.now(),
        feedbackItems: [],
        transcriptionBuffer: '',
        sourceId: 'window:test',
        sourceName: 'Injected Recovery',
        screenshotCount: 0,
        markedIssueCount: 0,
        pendingMarkedIssue: false,
      },
    });

    await expect(firstDialog).toBeHidden();
    const recovery = await expectContainedDialog(mainWindow, 'Recover Previous Session?');
    await recovery.getByRole('button', { name: /Discard/ }).click();
    await expect(recovery).toBeHidden();
    await expect(mainWindow.getByRole('dialog', { name: 'Export Feedback' })).toHaveCount(0);

    await clickApplicationMenuItem(application, 'File', 'Export...');
    const secondDialog = await expectContainedDialog(mainWindow, 'Export Feedback');
    await expect(secondDialog.getByRole('status'))
      .toContainText('A previous export is still finishing.');
    await expect(secondDialog.getByRole('button', { name: 'Export in progress...' })).toBeDisabled();
    expect(await application.evaluate(() => (
      globalThis as typeof globalThis & {
        __markuprxPendingExport?: { calls: number };
      }
    ).__markuprxPendingExport?.calls)).toBe(1);

    await application.evaluate(() => {
      const pending = (globalThis as typeof globalThis & {
        __markuprxPendingExport?: { resolvers: Array<(value: unknown) => void> };
      }).__markuprxPendingExport;
      pending?.resolvers.shift()?.({
        success: true,
        status: 'success',
        path: '/test/stale-export.md',
        format: 'markdown',
      });
    });

    await expect(secondDialog.getByRole('button', { name: 'Export as Markdown' })).toBeEnabled();
    await mainWindow.waitForTimeout(2_400);
    await expect(secondDialog).toBeVisible();
    await expect(secondDialog.getByRole('status')).toHaveCount(0);

    await secondDialog.getByRole('button', { name: 'Export as Markdown' }).click();
    expect(await application.evaluate(() => (
      globalThis as typeof globalThis & {
        __markuprxPendingExport?: { calls: number };
      }
    ).__markuprxPendingExport?.calls)).toBe(2);
    await application.evaluate(() => {
      const pending = (globalThis as typeof globalThis & {
        __markuprxPendingExport?: { resolvers: Array<(value: unknown) => void> };
      }).__markuprxPendingExport;
      pending?.resolvers.shift()?.({
        success: false,
        status: 'error',
        error: 'Fresh export remains retryable.',
      });
    });
    await expect(secondDialog.getByRole('alert')).toContainText('Fresh export remains retryable.');
  });

  test('has no serious accessibility violations on the home and settings surfaces', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    expect(await seriousAccessibilityViolations(popover)).toEqual([]);

    const window = await openWorkspaceView(application, popover, 'Settings');
    await expect(window.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await expect(window.getByRole('region', { name: 'Settings', exact: true })).toBeVisible();
    await window.waitForTimeout(500);
    expect(await seriousAccessibilityViolations(window)).toEqual([]);

    for (const theme of ['light', 'dark'] as const) {
      await revealSettingsSection(window, 'Appearance');
      await window.getByLabel('Theme Mode').selectOption(theme);
      await expect(window.locator('html')).toHaveAttribute('data-theme', theme);

      for (const sectionName of ['General', 'Recording', 'Appearance', 'Hotkeys', 'Providers', 'Feedback Service', 'Advanced']) {
        const section = await revealSettingsSection(window, sectionName);
        await expect(section.getByRole('heading', { level: 2 })).toBeInViewport();
        await expectSinglePortraitScroller(window, 'Settings');
        await expectStablePortraitSurface(window, 'Settings', theme);
      }
    }

    await setActiveWindowZoom(application, window, 2);
    try {
      await expectNoHorizontalDocumentOverflow(window);
      await expectSinglePortraitScroller(window, 'Settings');
      expect(await seriousAccessibilityViolations(window)).toEqual([]);
    } finally {
      await setActiveWindowZoom(application, window, 1);
    }
    await expectNoHorizontalDocumentOverflow(window);

    await window.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    expect(await window.evaluate(() => ({
      forcedColors: matchMedia('(forced-colors: active)').matches,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }))).toEqual({ forcedColors: true, reducedMotion: true });
    await revealSettingsSection(window, 'Recording');
    await expectNoHorizontalDocumentOverflow(window);
    expect(await seriousAccessibilityViolations(window)).toEqual([]);
    await window.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
  });

  test('shows every settings section on one page, in order, with focus on the heading', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;
    await popover.evaluate(() => window.markuprx.settings.set(
      'analysisProvider',
      'anthropic-api',
    ));

    const window = await openWorkspaceView(application, popover, 'Settings');
    const settings = window.getByRole('region', { name: 'Settings', exact: true });
    const heading = settings.getByRole('heading', { name: 'Settings', exact: true });
    await expect(settings.getByRole('tablist')).toHaveCount(0);
    await expect(settings.getByRole('tab')).toHaveCount(0);
    expect(await settings.getByRole('heading', { level: 2 }).allTextContents()).toEqual([
      'General', 'Recording', 'Appearance', 'Hotkeys', 'Providers', 'Feedback Service', 'Advanced',
    ]);
    await expectSettingsSectionAtTop(settings, 'General');
    await expect(heading).toBeFocused();
  });

  test('refreshes report-provider availability without clearing provider statuses', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    const window = await openWorkspaceView(application, popover, 'Settings');
    await revealSettingsSection(window, 'Providers');
    const refresh = window.getByRole('group', { name: 'Built-in providers' })
      .getByRole('button', { name: 'Look again' });
    const checkingStatuses = window.getByText('Checking availability…', { exact: true });

    await expect(refresh).toBeEnabled({ timeout: 10_000 });
    await expect(checkingStatuses).toHaveCount(0, { timeout: 10_000 });
    await refresh.click();
    await expect(refresh).toBeEnabled({ timeout: 10_000 });
    await expect(checkingStatuses).toHaveCount(0, { timeout: 10_000 });
  });

  test('scrolls to the Advanced section from AI Setup while leaving focus on it', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;
    await popover.evaluate(() => window.markuprx.settings.set(
      'analysisProvider',
      'anthropic-api',
    ));

    const window = await openWorkspaceView(application, popover, 'Settings');
    const settings = window.getByRole('region', { name: 'Settings', exact: true });
    await expectSettingsSectionAtTop(settings, 'General');

    const aiSetup = settings.getByRole('button', { name: 'AI Setup', exact: true });
    await aiSetup.focus();
    await aiSetup.press('Enter');
    await expectSettingsSectionAtTop(settings, 'Advanced');
    await expect(aiSetup).toBeFocused();
  });

  test('renders Settings as the approved workspace surface @public-screenshot', async () => {
    pinPublicScreenshotEnvironment(harness);
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;
    // Every section is on one page, so the output folder is always on screen:
    // show a neutral path instead of the harness's temporary folder.
    await popover.evaluate(() => window.markuprx.settings.set(
      'outputDirectory',
      '/home/tester/Documents/QA Assistant',
    ));
    const window = await openWorkspaceView(application, popover, 'Settings');
    await setRendererTheme(window, 'light');
    await expectPortraitWindow(application, window);
    await expect(window.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);

    const settings = window.getByRole('region', { name: 'Settings', exact: true });
    await expect(settings).toBeVisible();
    const settingsScroller = await expectSinglePortraitScroller(window, 'Settings');
    await expectStablePortraitSurface(window, 'Settings', 'light');
    await expectCompactSettingsPage(settings);
    await expect(settings.getByRole('tablist')).toHaveCount(0);

    await expect(settings.getByRole('button', { name: 'Back to QA Assistant', exact: true })).toHaveCount(0);
    await showWorkspaceView(window, 'Sessions');
    await expect(settings).toBeHidden();
    await showWorkspaceView(window, 'Settings');
    await expect(settings).toBeVisible();
    await expectSettingsSectionAtTop(settings, 'General');
    await expectStablePortraitSurface(window, 'Settings', 'light');

    await expectActionsWithinPortrait([
      settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General', exact: true }),
    ]);
    const resetAll = settings.getByRole('button', { name: 'Reset All to Defaults', exact: true });
    await resetAll.scrollIntoViewIfNeeded();
    await expectActionsWithinPortrait([resetAll]);

    await expect(window.getByLabel('Theme Mode')).toHaveValue('light');
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(settings.getByText(/QA Assistant v\d+\.\d+\.\d+/)).toBeVisible();
    await settingsScroller.evaluate((element) => { element.scrollTop = 0; });
    await expect.poll(() => settingsScroller.evaluate((element) => element.scrollTop)).toBe(0);
    await expectActionsWithinPortrait([
      settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General', exact: true }),
    ]);
    // The Providers section, further down the same page, names the harness's
    // temporary providers.json: show the usual location instead.
    await settings.getByText('/user-data/providers.json').evaluate((element) => {
      element.textContent = '~/.config/…/providers.json';
    });
    await expectPublicPortraitScreenshot(window, 'settings.png', 'settings-workspace.png');

    expect(await seriousAccessibilityViolations(window)).toEqual([]);
  });

  test('renders Keyboard Shortcuts as a workspace surface @public-screenshot', async () => {
    pinPublicScreenshotEnvironment(harness);
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );
    await setRendererTheme(window, 'light');
    await expectPortraitWindow(application, window);
    await expect(window.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toHaveCount(0);
    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    await expect(shortcuts).toHaveCount(1);
    await expect(window.getByRole('region', { name: 'Keyboard shortcuts list', exact: true }))
      .toBeVisible();
    await expect(shortcuts.getByPlaceholder('Search shortcuts...')).toBeVisible();
    await expect(shortcuts.getByRole('heading', { name: 'Recording' })).toBeVisible();
    const scroller = await expectSinglePortraitScroller(window, 'Keyboard Shortcuts');
    await expectStablePortraitSurface(window, 'Keyboard Shortcuts', 'light');
    await expectNormalizedPortraitMetrics(
      window,
      'Keyboard Shortcuts',
      shortcuts.getByPlaceholder('Search shortcuts...'),
    );
    const scrollLayout = await scroller.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(scrollLayout.scrollHeight).toBeGreaterThan(scrollLayout.clientHeight);
    expect(scrollLayout.scrollWidth).toBeLessThanOrEqual(scrollLayout.clientWidth);
    await expectActionsWithinPortrait([
      shortcuts.getByRole('button', {
        name: 'Rebind Start/Stop Recording',
        exact: true,
      }),
    ]);
    await scroller.evaluate((element) => { element.scrollTop = 0; });
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
    await expectPublicPortraitScreenshot(
      window,
      'keyboard-shortcuts.png',
      'shortcuts-workspace.png',
    );
    expect(await seriousAccessibilityViolations(window)).toEqual([]);
  });

  test('makes customizable shortcut rows keyboard accessible', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    const rebind = shortcuts.getByRole('button', {
      name: 'Rebind Start/Stop Recording',
      exact: true,
    });
    await expect(rebind).toBeVisible();
    await expect(shortcuts.getByPlaceholder('Search shortcuts...')).toBeFocused();
    await window.keyboard.press('Tab');
    await expect(rebind).toBeFocused();
    const focusStyle = await rebind.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    expect(focusStyle.outlineStyle).not.toBe('none');
    expect(Number.parseFloat(focusStyle.outlineWidth)).toBeGreaterThan(0);

    await rebind.press('Enter');
    await expect(shortcuts.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(shortcuts.getByRole('button', {
      name: 'Rebind Start/Stop Recording',
      exact: true,
    })).toHaveCount(0);
    expect(await seriousAccessibilityViolations(window)).toEqual([]);
    await shortcuts.getByRole('button', { name: 'Cancel' }).click();

    const rebindWithSpace = shortcuts.getByRole('button', {
      name: 'Rebind Start/Stop Recording',
      exact: true,
    });
    await rebindWithSpace.focus();
    await rebindWithSpace.press('Space');
    await expect(shortcuts.getByRole('button', { name: 'Cancel' })).toBeVisible();
  });

  test('Escape cancels active shortcut capture without closing Shortcuts', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    const recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    expect(await recordingRow.locator('kbd').allTextContents()).toEqual([primaryKey, '⇧', 'F']);

    await recordingRow.click();
    await window.keyboard.press('Control+Alt+J');
    await expect(shortcuts.getByRole('button', { name: 'Save' })).toBeVisible();
    await window.keyboard.press('Escape');

    await expect(shortcuts).toBeVisible();
    await expect(shortcuts.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    expect(await recordingRow.locator('kbd').allTextContents()).toEqual([primaryKey, '⇧', 'F']);
  });

  test('registers and persists a shortcut rebind from the app surface', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    const homeAction = popover.getByRole('button', { name: /start session/i });
    await expect(homeAction).toBeVisible();
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    let shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    let recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    await recordingRow.click();
    await window.keyboard.press('Control+Alt+J');
    await shortcuts.getByRole('button', { name: 'Save' }).click();

    const expectedAccelerator = 'CommandOrControl+Alt+J';
    await expect.poll(() => window.evaluate(async () => {
      const [registered, persisted] = await Promise.all([
        window.markuprx.hotkeys.getConfig(),
        window.markuprx.settings.get('hotkeys'),
      ]);
      return {
        registered: registered.toggleRecording,
        persisted: persisted.toggleRecording,
      };
    })).toEqual({
      registered: expectedAccelerator,
      persisted: expectedAccelerator,
    });

    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    await expect.poll(() => recordingRow.locator('kbd').allTextContents())
      .toEqual([primaryKey, '⌥', 'J']);

    await window.keyboard.press('Escape');
    await expect(shortcuts).toBeHidden();
    await clickApplicationMenuItem(application, 'Help', 'Keyboard Shortcuts');
    shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    await expect.poll(() => recordingRow.locator('kbd').allTextContents())
      .toEqual([primaryKey, '⌥', 'J']);
  });

  test('restores a persisted shortcut registration after relaunch', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ initializeHotkeys: true });
    let launched = await launchApplication(harness);
    application = launched.application;
    let popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    let window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );
    let shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    let recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    await recordingRow.click();
    await window.keyboard.press('Control+Alt+J');
    await shortcuts.getByRole('button', { name: 'Save' }).click();

    const expectedAccelerator = 'CommandOrControl+Alt+J';
    await expect.poll(() => window.evaluate(async () => ({
      live: (await window.markuprx.hotkeys.getConfig()).toggleRecording,
      persisted: (await window.markuprx.settings.get('hotkeys')).toggleRecording,
    }))).toEqual({
      live: expectedAccelerator,
      persisted: expectedAccelerator,
    });
    expect(await application.evaluate(({ globalShortcut }, accelerator) => (
      globalShortcut.isRegistered(accelerator)
    ), expectedAccelerator)).toBe(true);

    await application.close();
    application = null;
    launched = await launchApplication(harness);
    application = launched.application;
    popover = launched.mainWindow;
    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();

    const restored = await popover.evaluate(async () => ({
      live: (await window.markuprx.hotkeys.getConfig()).toggleRecording,
      persisted: (await window.markuprx.settings.get('hotkeys')).toggleRecording,
    }));
    expect(restored).toEqual({
      live: expectedAccelerator,
      persisted: expectedAccelerator,
    });
    expect(await application.evaluate(({ globalShortcut }, accelerator) => (
      globalShortcut.isRegistered(accelerator)
    ), expectedAccelerator)).toBe(true);

    window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );
    shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    await expect.poll(() => recordingRow.locator('kbd').allTextContents())
      .toEqual([primaryKey, '⌥', 'J']);
  });

  test('persists the actual fallback configuration chosen during startup', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ initializeHotkeys: true });
    let launched = await launchApplication(harness);
    application = launched.application;
    let window = launched.mainWindow;

    await expect(window.getByRole('button', { name: /start session/i })).toBeVisible();
    const configured = {
      toggleRecording: 'CommandOrControl+Alt+J',
      manualScreenshot: 'CommandOrControl+Alt+J',
      pauseResume: 'CommandOrControl+Alt+K',
    };
    await window.evaluate((hotkeys) => window.markuprx.settings.set('hotkeys', hotkeys), configured);
    await application.close();
    application = null;

    launched = await launchApplication(harness);
    application = launched.application;
    window = launched.mainWindow;
    await expect(window.getByRole('button', { name: /start session/i })).toBeVisible();

    const reconciled = await window.evaluate(async () => ({
      live: await window.markuprx.hotkeys.getConfig(),
      persisted: await window.markuprx.settings.get('hotkeys'),
    }));
    expect(reconciled.persisted).toEqual(reconciled.live);
    expect(reconciled.live.toggleRecording).toBe(configured.toggleRecording);
    expect(reconciled.live.manualScreenshot).not.toBe(configured.manualScreenshot);
    expect(new Set(Object.values(reconciled.live)).size).toBe(3);
    for (const accelerator of Object.values(reconciled.live)) {
      expect(await application.evaluate(({ globalShortcut }, registeredAccelerator) => (
        globalShortcut.isRegistered(registeredAccelerator)
      ), accelerator)).toBe(true);
    }
  });

  test('reports and displays the actual fallback when a requested shortcut is unavailable', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    const reserved = await application.evaluate(({ globalShortcut }) => (
      globalShortcut.register('CommandOrControl+Alt+J', () => {})
    ));
    expect(reserved).toBe(true);
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    const recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    await recordingRow.click();
    await window.keyboard.press('Control+Alt+J');
    await shortcuts.getByRole('button', { name: 'Save' }).click();

    const expectedFallback = 'CommandOrControl+Shift+R';
    await expect.poll(() => window.evaluate(async () => {
      const [registered, persisted] = await Promise.all([
        window.markuprx.hotkeys.getConfig(),
        window.markuprx.settings.get('hotkeys'),
      ]);
      return {
        registered: registered.toggleRecording,
        persisted: persisted.toggleRecording,
      };
    })).toEqual({
      registered: expectedFallback,
      persisted: expectedFallback,
    });
    await expect(shortcuts.getByRole('status'))
      .toContainText(/requested shortcut.*unavailable.*using.*shift.*r/i);
    await expect(shortcuts.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    expect(await recordingRow.locator('kbd').allTextContents())
      .toEqual([primaryKey, '⇧', 'R']);
  });

  test('rolls back a registered shortcut when settings persistence fails', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({
      initializeHotkeys: true,
      failHotkeyPersistenceAfterRegistration: true,
    });
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await expect(popover.getByRole('button', { name: /start session/i })).toBeVisible();
    await expect.poll(() => popover.evaluate(async () => {
      const config = await window.markuprx.hotkeys.getConfig();
      return window.markuprx.settings.get('hotkeys').then((stored) => (
        stored.toggleRecording === config.toggleRecording
      ));
    })).toBe(true);
    const priorAccelerator = await popover.evaluate(async () => (
      (await window.markuprx.hotkeys.getConfig()).toggleRecording
    ));
    expect(await application.evaluate(({ globalShortcut }, accelerator) => (
      globalShortcut.isRegistered(accelerator)
    ), priorAccelerator)).toBe(true);
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    const recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    await recordingRow.click();
    await window.keyboard.press('Control+Alt+J');
    const save = shortcuts.getByRole('button', { name: 'Save' });
    await save.click();

    await expect(shortcuts.getByRole('alert')).toContainText(/unable|shortcut|hotkey/i);
    await expect(save).toBeEnabled();
    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    expect(await recordingRow.locator('kbd').allTextContents())
      .toEqual([primaryKey, '⌥', 'J']);

    const unchanged = await window.evaluate(async () => {
      const [registered, persisted] = await Promise.all([
        window.markuprx.hotkeys.getConfig(),
        window.markuprx.settings.get('hotkeys'),
      ]);
      return {
        registered: registered.toggleRecording,
        persisted: persisted.toggleRecording,
      };
    });
    expect(unchanged).toEqual({
      registered: priorAccelerator,
      persisted: priorAccelerator,
    });
    const registrations = await application.evaluate(({ globalShortcut }, accelerators) => ({
      prior: globalShortcut.isRegistered(accelerators.prior),
      requested: globalShortcut.isRegistered(accelerators.requested),
    }), {
      prior: priorAccelerator,
      requested: 'CommandOrControl+Alt+J',
    });
    expect(registrations).toEqual({ prior: true, requested: false });
  });

  test('preserves shortcut search in the workspace surface', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    const homeAction = popover.getByRole('button', { name: /start session/i });
    await expect(homeAction).toBeVisible();
    const window = await openWorkspaceSurface(
      application,
      () => clickApplicationMenuItem(application!, 'Help', 'Keyboard Shortcuts'),
    );

    const shortcuts = window.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
    const search = shortcuts.getByPlaceholder('Search shortcuts...');
    await expect(search).toBeFocused();
    await search.fill('pause');
    await expect(shortcuts.getByText('Pause/Resume', { exact: true })).toBeVisible();
    await shortcuts.getByRole('button', { name: 'Clear shortcut search' }).click();
    await expect(search).toBeFocused();

    const recordingRow = shortcuts.locator('.ff-shortcut-row')
      .filter({ hasText: 'Start/Stop Recording' });
    const primaryKey = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    expect(await recordingRow.locator('kbd').allTextContents()).toEqual([primaryKey, '⇧', 'F']);

    await recordingRow.click();
    await expect(shortcuts.getByText('Press keys...', { exact: true })).toBeVisible();
    await window.keyboard.press('Control+Shift+S');
    await expect(shortcuts.getByText('Conflicts with: Take Screenshot', { exact: true }))
      .toBeVisible();
    await shortcuts.getByRole('button', { name: 'Cancel' }).click();
    await expect(shortcuts.getByText('Press keys...', { exact: true })).toHaveCount(0);

    await window.keyboard.press('Escape');
    await expect(shortcuts).toBeHidden();
  });

  test('keeps recording and processing HUDs matched to their compact windows', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ processingDelayMs: 500 });
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;

    await selectDeterministicWindow(application, window);
    await expectHudWindow(application, window, { width: 316, height: 90 });
    expect(await window.evaluate(async () => window.markuprx.e2e?.injectTranscript(
      'Portrait HUD completion fixture.',
      Date.now(),
    ))).toEqual({ success: true });

    await window.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(async () => {
      const pageUrl = window.url();
      const bounds = await application!.evaluate(({ BrowserWindow }, url) => {
        const candidate = BrowserWindow.getAllWindows()
          .find((current) => current.webContents.getURL() === url);
        return candidate?.getBounds() ?? null;
      }, pageUrl);
      return bounds?.width === 320 && bounds.height === 140;
    }).toBe(true);
    await expectHudWindow(application, window, { width: 320, height: 140 });
    await expect.poll(async () => (await diagnostics(window)).state, {
      timeout: 60_000,
    }).toBe('complete');
    await expect(window.getByRole('heading', { name: 'Report Ready' })).toBeVisible({
      timeout: 60_000,
    });
    await expectCompactBar(application, window);
  });

  test('stops Reset All after the first persistence failure', async () => {
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ failSettingsKey: 'outputDirectory' });
    const launched = await launchApplication(harness);
    application = launched.application;
    const popover = launched.mainWindow;

    await popover.evaluate(() => window.markuprx.settings.set('theme', 'dark'));
    const window = await openWorkspaceView(application, popover, 'Settings');
    await expect(window.getByRole('region', { name: 'Settings', exact: true })).toBeVisible();
    await window.getByRole('button', { name: 'Reset All to Defaults', exact: true }).click();

    await expect(window.getByText('Unable to save', { exact: true })).toBeVisible();
    await expect.poll(() => window.evaluate(() => window.markuprx.settings.get('theme'))).toBe('dark');
  });

  test('applies custom appearance settings immediately and restores them from app settings', async () => {
    let launched = await launchApplication(harness);
    application = launched.application;
    let popover = launched.mainWindow;

    let window = await openWorkspaceView(application, popover, 'Settings');
    await revealSettingsSection(window, 'Appearance');
    await window.getByLabel('Theme Mode').selectOption('dark');
    await expect.poll(() => window.evaluate(() =>
      document.documentElement.getAttribute('data-theme'))).toBe('dark');

    const customAccent = '#123456';
    await window.getByLabel('Choose a custom accent color').evaluate((element, value) => {
      const input = element as HTMLInputElement;
      const nativeSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      nativeSetter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, customAccent);
    await expect.poll(() => window.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent-default').trim(),
    )).toBe(customAccent);
    await expect.poll(() => window.evaluate(async () => ({
      theme: await window.markuprx.settings.get('theme'),
      accentColor: await window.markuprx.settings.get('accentColor'),
    }))).toEqual({ theme: 'dark', accentColor: customAccent });
    await expect(window.getByText('Saved', { exact: true })).toBeVisible();

    // Prove the canonical Electron settings store restores appearance instead of
    // accidentally relying on ThemeProvider's localStorage cache.
    await window.evaluate(() => localStorage.clear());
    await application.close();
    application = null;

    launched = await launchApplication(harness);
    application = launched.application;
    popover = launched.mainWindow;
    await expect.poll(() => popover.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      accent: getComputedStyle(document.documentElement)
        .getPropertyValue('--accent-default')
        .trim(),
    }))).toEqual({ theme: 'dark', accent: customAccent });

    window = await openWorkspaceView(application, popover, 'Settings');
    const appearanceSection = await revealSettingsSection(window, 'Appearance');
    await appearanceSection.getByTitle('Reset section to defaults').click();
    await expect.poll(() => window.evaluate(async () => ({
      theme: await window.markuprx.settings.get('theme'),
      accentColor: await window.markuprx.settings.get('accentColor'),
      appliedAccent: getComputedStyle(document.documentElement)
        .getPropertyValue('--accent-default')
        .trim(),
    }))).toEqual({
      theme: 'system',
      accentColor: '#3b82f6',
      appliedAccent: '#3b82f6',
    });
  });

  test('selects the deterministic window and enters the annotation-ready recording HUD', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const window = launched.mainWindow;
    await selectDeterministicWindow(application, window);

    await expect(window.getByRole('status', { name: 'Recording in progress' })).toBeVisible();
    await expect(window.getByText(annotationHoldPattern())).toBeVisible();
  });

  test('supports selector keyboard modes and cancellation without starting a session', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const selectorPromise = application.waitForEvent('window');
    await mainWindow.getByRole('button', { name: /start session/i }).click();
    const selector = await selectorPromise;
    await expect(selector.getByRole('main', { name: 'Choose what QA Assistant should record' }))
      .toBeVisible();

    await selector.keyboard.press('r');
    await expect(selector.getByRole('button', { name: /Region/ })).toHaveAttribute('aria-pressed', 'true');
    await selector.keyboard.press('s');
    await expect(selector.getByRole('button', { name: /Full Screen/ })).toHaveAttribute('aria-pressed', 'true');
    await selector.keyboard.press('w');
    await expect(selector.getByRole('button', { name: /Window/ })).toHaveAttribute('aria-pressed', 'true');
    expect(await seriousAccessibilityViolations(selector)).toEqual([]);

    await Promise.all([
      selector.waitForEvent('close'),
      selector.keyboard.press('Escape').catch(() => {
        // The keydown intentionally destroys the selector before Playwright sends keyup.
      }),
    ]);
    await expect(mainWindow.getByRole('button', { name: /start session/i })).toBeVisible();
    await expect.poll(async () => (await diagnostics(mainWindow)).state).toBe('idle');
  });

  test('keeps ordinary clicks harmless until marks exist and preserves pending marks across pause', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    await input.next();

    await input.next({ primaryDown: true });
    await input.next({ primaryDown: false });
    expect((await diagnostics(mainWindow)).markedIssueCount).toBe(0);
    await expect(annotation.getByRole('region', { name: 'Annotation tools' })).toBeHidden();

    await input.next({ modifierDown: true });
    await expect(annotation.getByRole('region', { name: 'Annotation tools' })).toBeVisible();
    await drawStroke(annotation);
    await input.next({ modifierDown: false });
    await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(true);

    expect(await mainWindow.evaluate(() => window.markuprx.session.pause()))
      .toEqual({ success: true });
    await expect(mainWindow.getByText('Paused · your current marks are preserved')).toBeVisible();
    await input.next({ modifierDown: true });
    await expect(annotation.getByRole('region', { name: 'Annotation tools' })).toBeHidden();

    expect(await mainWindow.evaluate(() => window.markuprx.session.resume()))
      .toEqual({ success: true });
    await expect(mainWindow.getByText('Marked area ready · click to save and continue')).toBeVisible();
    await input.next({ modifierDown: false });
    await input.next({ primaryDown: true });
    await input.next({ primaryDown: false });
    await expect.poll(async () => (await diagnostics(mainWindow)).markedIssueCount).toBe(1);

    await cancelActiveSession(mainWindow);
    expect(await readdir(harness.outputRoot)).toEqual([]);
  });

  test('commits one marked screenshot when modifier release and navigation click arrive together', async () => {
    test.setTimeout(60_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    await input.next();
    await input.next({ modifierDown: true });
    await drawStroke(annotation, { x: 210, y: 170 }, { x: 430, y: 260 });

    const comment = 'The combined release click must preserve this evidence.';
    expect(await mainWindow.evaluate(async ({ text, recordedAt }) => {
      if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
      return window.markuprx.e2e.injectTranscript(text, recordedAt);
    }, { text: comment, recordedAt: Date.now() })).toEqual({ success: true });
    await mainWindow.waitForTimeout(1_900);

    // A single observer tick can contain both the modifier-up edge and the
    // primary-down edge. Production must snapshot before the clear event.
    await input.next({ modifierDown: false, primaryDown: true });
    await input.next({ primaryDown: false });
    await expect.poll(async () => (await diagnostics(mainWindow))).toMatchObject({
      markedIssueCount: 1,
      pendingMarkedIssue: false,
    });

    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
      .toBeVisible({ timeout: 45_000 });
    await expect.poll(async () => {
      const entries = await readdir(harness.outputRoot, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).length;
    }, { timeout: 45_000 }).toBe(1);
    const sessionDir = await findOnlySessionDirectory(harness.outputRoot);
    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    expect(report).toContain(comment);
    expect(report).toContain('./screenshots/marked-issue-001.png');
    expect((await stat(join(sessionDir, 'screenshots', 'marked-issue-001.png'))).size)
      .toBeGreaterThan(1_000);
  });

  test('finalizes an unclicked marked area with narration when Stop is chosen', async () => {
    test.setTimeout(90_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    const comment = 'The final pending mark must be included when recording stops.';

    await input.next();
    await input.next({ modifierDown: true });
    await drawStroke(annotation, { x: 230, y: 190 }, { x: 450, y: 280 });
    await input.next({ modifierDown: false });
    await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(true);
    expect(await mainWindow.evaluate(async ({ text, recordedAt }) => {
      if (!window.markuprx.e2e) throw new Error('Electron test bridge is unavailable.');
      return window.markuprx.e2e.injectTranscript(text, recordedAt);
    }, { text: comment, recordedAt: Date.now() })).toEqual({ success: true });
    await mainWindow.waitForTimeout(2_200);

    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
      .toBeVisible({ timeout: 60_000 });

    const sessionDir = await findOnlySessionDirectory(harness.outputRoot);
    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    const metadata = JSON.parse(
      await readFile(join(sessionDir, 'metadata.json'), 'utf8'),
    ) as {
      itemCount: number;
      screenshotCount: number;
      markedIssues: Array<{ id: string; comment?: string; screenshotPath?: string }>;
    };
    expect(report).toContain('### MX-001');
    expect(report).toContain(comment);
    expect(report).toContain('./screenshots/marked-issue-001.png');
    expect(metadata).toMatchObject({
      itemCount: 1,
      screenshotCount: 1,
      markedIssues: [{
        id: 'marked-issue-001',
        comment,
        screenshotPath: 'screenshots/marked-issue-001.png',
      }],
    });
    expect((await stat(join(sessionDir, 'screenshots', 'marked-issue-001.png'))).size)
      .toBeGreaterThan(1_000);
  });

  test('keeps marked evidence isolated across back-to-back sessions', async () => {
    test.setTimeout(120_000);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const firstComment = 'First session checkout feedback.';
    const secondComment = 'Second session navigation feedback.';

    const recordOneIssue = async (
      comment: string,
      tool: 'Pen' | 'Circle',
      color: string,
    ): Promise<void> => {
      const annotation = await selectDeterministicWindow(application!, mainWindow);
      const input = createInputSequence(mainWindow);
      await input.next();
      await drawAndCommitIssue({
        annotation,
        mainWindow,
        input,
        ordinal: 1,
        tool,
        color,
        comment,
      });
      await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(mainWindow.getByRole('heading', { name: 'Report Ready' }))
        .toBeVisible({ timeout: 60_000 });
    };

    await recordOneIssue(firstComment, 'Pen', '#ff3b30');
    await expect.poll(async () => {
      const entries = await readdir(harness.outputRoot, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).length;
    }).toBe(1);

    await recordOneIssue(secondComment, 'Circle', '#ffcc00');
    await expect.poll(async () => {
      const entries = await readdir(harness.outputRoot, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).length;
    }, { timeout: 60_000 }).toBe(2);

    const sessionDirectories = (await readdir(harness.outputRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(harness.outputRoot, entry.name));
    const sessions = await Promise.all(sessionDirectories.map(async (sessionDir) => ({
      sessionDir,
      report: await readFile(join(sessionDir, 'feedback-report.md'), 'utf8'),
      metadata: JSON.parse(
        await readFile(join(sessionDir, 'metadata.json'), 'utf8'),
      ) as {
        sessionId: string;
        screenshotCount: number;
        markedIssues: Array<{ id: string; comment?: string; screenshotPath?: string }>;
      },
    })));

    expect(new Set(sessions.map(({ metadata }) => metadata.sessionId)).size).toBe(2);
    expect(sessions.filter(({ report }) => report.includes(firstComment))).toHaveLength(1);
    expect(sessions.filter(({ report }) => report.includes(secondComment))).toHaveLength(1);
    expect(sessions.every(({ report }) =>
      report.includes('./screenshots/marked-issue-001.png'))).toBe(true);
    expect(sessions.every(({ metadata }) =>
      metadata.screenshotCount === 1 && metadata.markedIssues.length === 1)).toBe(true);

    const firstSession = sessions.find(({ report }) => report.includes(firstComment));
    const secondSession = sessions.find(({ report }) => report.includes(secondComment));
    expect(firstSession?.report).not.toContain(secondComment);
    expect(secondSession?.report).not.toContain(firstComment);
    expect(firstSession?.metadata.markedIssues).toMatchObject([{
      id: 'marked-issue-001',
      comment: firstComment,
      screenshotPath: 'screenshots/marked-issue-001.png',
    }]);
    expect(secondSession?.metadata.markedIssues).toMatchObject([{
      id: 'marked-issue-001',
      comment: secondComment,
      screenshotPath: 'screenshots/marked-issue-001.png',
    }]);
    for (const { sessionDir } of sessions) {
      expect((await stat(join(sessionDir, 'screenshots', 'marked-issue-001.png'))).size)
        .toBeGreaterThan(1_000);
    }
  });

  test('recovers from modifier monitoring failure with Draw, Undo, Clear, and Done controls', async () => {
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);

    expect(await mainWindow.evaluate(() => window.markuprx.e2e?.setInputAvailable(
      false,
      'Injected observer failure.',
    ))).toEqual({ success: true });
    const drawButton = mainWindow.getByRole('button', { name: 'Draw', exact: true });
    await expect(drawButton).toBeVisible();
    await expect(mainWindow.getByText('Choose Draw, mark the screen, then choose Done to save'))
      .toBeVisible();
    await expect(annotation.getByText('Hold-to-draw is unavailable · use the fallback Draw control'))
      .toBeVisible();

    await drawButton.click();
    const tools = annotation.getByRole('region', { name: 'Annotation tools' });
    await expect(tools).toBeVisible();
    await drawStroke(annotation);
    await tools.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(false);

    await drawStroke(annotation, { x: 220, y: 150 }, { x: 420, y: 260 });
    await tools.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(false);

    await drawStroke(annotation, { x: 260, y: 160 }, { x: 500, y: 280 });
    await tools.getByRole('button', { name: 'Done · Esc', exact: true }).click();
    await expect.poll(async () => (await diagnostics(mainWindow)).markedIssueCount).toBe(1);
    await expect(tools).toBeHidden();

    expect(await mainWindow.evaluate(() => window.markuprx.e2e?.setInputAvailable(true)))
      .toEqual({ success: true });
    await expect(drawButton).toBeHidden();
    await expect(mainWindow.getByText(annotationHoldPattern())).toBeVisible();
    await expect(mainWindow.getByText('+1', { exact: true })).toBeHidden();
    expect(await seriousAccessibilityViolations(mainWindow)).toEqual([]);
    expect(await seriousAccessibilityViolations(annotation)).toEqual([]);

    await cancelActiveSession(mainWindow);
  });

  test('recovers committed marked evidence and narration after forced process termination', async () => {
    test.setTimeout(90_000);
    let launched = await launchApplication(harness);
    application = launched.application;
    let mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    await input.next();

    const recoveredComment = `The recovered checkout button needs more contrast. ${'unbroken-recovery-note-'.repeat(18)}`;
    await drawAndCommitIssue({
      annotation,
      mainWindow,
      input,
      ordinal: 1,
      tool: 'Circle',
      color: '#ff3b30',
      comment: recoveredComment,
    });

    // Leave a second drawing uncommitted to prove recovery distinguishes a
    // completed issue from marks that were never saved by an ordinary click.
    await input.next({ modifierDown: true });
    await drawStroke(annotation, { x: 250, y: 260 }, { x: 470, y: 330 });
    await input.next({ modifierDown: false });
    await expect.poll(async () => (await diagnostics(mainWindow)).pendingMarkedIssue).toBe(true);

    // Exercise the production five-second crash autosave, then kill the main
    // process without Electron's clean-exit handlers.
    await mainWindow.waitForTimeout(5_750);
    const crashed = application.waitForEvent('close');
    application.process().kill('SIGKILL');
    await crashed;
    application = null;

    launched = await launchApplication(harness);
    application = launched.application;
    mainWindow = launched.mainWindow;
    await expectPortraitWindow(application, mainWindow);
    const recoveryDialog = await expectContainedDialog(mainWindow, 'Recover Previous Session?');
    const showDetails = recoveryDialog.getByRole('button', { name: 'Show details' });
    const recoverAction = recoveryDialog.getByRole('button', { name: /Recover Session/ });
    await expect(showDetails).toBeFocused();
    await expect(recoveryDialog.locator('..'))
      .toHaveAttribute('data-contained-dialog-stack-index', '0');
    await clickApplicationMenuItem(application, 'File', 'Export...');
    await expect(mainWindow.getByRole('dialog', { name: 'Export Feedback' })).toHaveCount(0);
    await expect(mainWindow.getByRole('dialog')).toHaveCount(1);
    await expect(showDetails).toBeFocused();
    await showDetails.focus();
    await mainWindow.keyboard.press('Shift+Tab');
    await expect(recoverAction).toBeFocused();
    await mainWindow.keyboard.press('Tab');
    await expect(showDetails).toBeFocused();
    await showDetails.click();
    await expectContainedDialog(mainWindow, 'Recover Previous Session?');
    await expect(recoveryDialog.getByText('Marked issues:')).toBeVisible();
    await expect(recoveryDialog.getByText('1', { exact: true })).toBeVisible();
    await expect(recoveryDialog.getByText('Uncommitted drawing:')).toBeVisible();
    await expect(recoveryDialog.getByText('Not included', { exact: true })).toBeVisible();
    expect(await seriousAccessibilityViolations(mainWindow)).toEqual([]);

    await recoveryDialog.getByRole('button', { name: /Recover Session/ }).click();
    await expect(recoveryDialog).toBeHidden({ timeout: 30_000 });
    await expect(mainWindow.getByRole('dialog', { name: 'Export Feedback' })).toHaveCount(0);
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' })).toBeVisible();

    const sessionDir = await findOnlySessionDirectory(harness.outputRoot);
    const reportPath = join(sessionDir, 'feedback-report.md');
    const report = await readFile(reportPath, 'utf8');
    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      screenshotCount: number;
      markedIssues: Array<{ id: string; comment?: string; screenshotPath?: string }>;
    };
    expect(report).toContain('(Recovered) Feedback Report');
    expect(report).toContain(recoveredComment);
    expect(report).toContain('./screenshots/marked-issue-001.png');
    expect(report).not.toContain('MX-002');
    expect(metadata.screenshotCount).toBe(1);
    expect(metadata.markedIssues).toMatchObject([{
      id: 'marked-issue-001',
      comment: recoveredComment,
      screenshotPath: 'screenshots/marked-issue-001.png',
    }]);
    expect((await stat(join(sessionDir, 'screenshots', 'marked-issue-001.png'))).size)
      .toBeGreaterThan(1_000);
    // The recovered session is reachable from the popover through the workspace.
    await expect(mainWindow.getByRole('button', { name: 'Open Session in Workspace' })).toBeVisible();
  });

  test('records three separately narrated marked issues and generates complete evidence @public-screenshot', async () => {
    test.setTimeout(90_000);
    await harness.cleanup();
    harness = await createElectronHarnessEnvironment({ reviewSaveDelayMs: 500 });
    pinPublicScreenshotEnvironment(harness);
    const launched = await launchApplication(harness);
    application = launched.application;
    const mainWindow = launched.mainWindow;
    const annotation = await selectDeterministicWindow(application, mainWindow);
    const input = createInputSequence(mainWindow);
    await input.next();

    const cases = [
      {
        tool: 'Pen' as const,
        color: '#ff3b30',
        comment: 'Acme Checkout should show the final total before purchase.',
      },
      {
        tool: 'Circle' as const,
        color: '#ffcc00',
        comment: 'Northstar profile cards shift when the status badge wraps.',
      },
      {
        tool: 'Highlight' as const,
        color: '#34c759',
        comment: 'The demo confirmation message needs a clear recovery action.',
      },
    ];

    for (const [index, issue] of cases.entries()) {
      await drawAndCommitIssue({
        annotation,
        mainWindow,
        input,
        ordinal: index + 1,
        ...issue,
      });
    }

    await mainWindow.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(async () => {
      const entries = await readdir(harness.outputRoot, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).length;
    }, { timeout: 60_000 }).toBe(1);

    const sessionDir = await findOnlySessionDirectory(harness.outputRoot);
    const reportPath = join(sessionDir, 'feedback-report.md');
    await expect.poll(async () => {
      try {
        return (await stat(reportPath)).size;
      } catch {
        return 0;
      }
    }, { timeout: 60_000 }).toBeGreaterThan(100);
    await expect.poll(async () => {
      try {
        const parsed = JSON.parse(
          await readFile(join(sessionDir, 'metadata.json'), 'utf8'),
        ) as { markedIssues?: Array<{ comment?: string }> };
        return parsed.markedIssues?.map((issue) => issue.comment) ?? [];
      } catch {
        return [];
      }
    }, { timeout: 60_000 }).toEqual(cases.map((issue) => issue.comment));
    await expect.poll(async () => {
      try {
        return (await stat(join(sessionDir, 'processing-trace.json'))).size;
      } catch {
        return 0;
      }
    }, { timeout: 60_000 }).toBeGreaterThan(100);

    const report = await readFile(reportPath, 'utf8');
    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      itemCount: number;
      screenshotCount: number;
      markedIssues: Array<{
        id: string;
        ordinal: number;
        comment?: string;
        screenshotPath?: string;
        transcriptSegmentIds: string[];
      }>;
      reviewFeedbackItems?: Array<{ id: string; screenshots: Array<{ imagePath: string; base64?: string }> }>;
    };
    // The workspace reopens past sessions from these items.
    expect(metadata.reviewFeedbackItems?.map((item) => item.id)).toEqual(
      expect.arrayContaining(['marked-issue-001', 'marked-issue-002', 'marked-issue-003']),
    );
    for (const item of metadata.reviewFeedbackItems ?? []) {
      for (const screenshot of item.screenshots) {
        expect(screenshot.base64).toBeUndefined();
        expect((await stat(screenshot.imagePath)).isFile()).toBe(true);
      }
    }
    expect(metadata.markedIssues.map((issue) => issue.id)).toEqual([
      'marked-issue-001',
      'marked-issue-002',
      'marked-issue-003',
    ]);
    expect(metadata.markedIssues.map((issue) => issue.comment)).toEqual(
      cases.map((issue) => issue.comment),
    );
    expect(new Set(metadata.markedIssues.flatMap((issue) => issue.transcriptSegmentIds)).size).toBe(3);
    expect(metadata.itemCount).toBe(3);
    expect(metadata.screenshotCount).toBe(3);
    expect(report).toContain(`Items: ${metadata.itemCount} | Screenshots: 3`);
    expect(report).toContain('3 screenshots were aligned to spoken context.');

    for (const [index, issue] of cases.entries()) {
      const ordinal = index + 1;
      const issueId = `marked-issue-${String(ordinal).padStart(3, '0')}`;
      expect(report.match(new RegExp(`^### MX-${String(ordinal).padStart(3, '0')}$`, 'gm')))
        .toHaveLength(1);
      const section = markedIssueSection(report, ordinal);
      expect(occurrences(section, issue.comment)).toBe(1);
      expect(occurrences(section, `${issueId}.png`)).toBe(1);

      const screenshotPath = join(sessionDir, 'screenshots', `${issueId}.png`);
      const screenshotMetadata = await sharp(screenshotPath).metadata();
      expect(screenshotMetadata.format).toBe('png');
      expect(screenshotMetadata.width).toBe(960);
      expect(screenshotMetadata.height).toBe(540);
      expect((await stat(screenshotPath)).size).toBeGreaterThan(1_000);
    }

    const sessionFiles = await readdir(sessionDir);
    const recordingName = sessionFiles.find((name) => /^session-recording\./.test(name));
    expect(recordingName).toBeTruthy();
    expect((await stat(join(sessionDir, recordingName!))).size).toBeGreaterThan(1_000);
    expect((await stat(join(sessionDir, 'session-audio.wav'))).size).toBeGreaterThan(1_000);
    expect((await stat(join(sessionDir, 'processing-trace.json'))).size).toBeGreaterThan(100);

    await expect.poll(async () => (await diagnostics(mainWindow)).state).toBe('complete');
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' })).toBeVisible();
    await expectCompactBar(application, mainWindow);
    // The lightened popover keeps the capture controls and links to the
    // finished session; the report, history and settings live in the workspace.
    await expect(mainWindow.getByText('Latest Report Path')).toHaveCount(0);
    await expect(mainWindow.getByText(reportPath, { exact: true })).toHaveCount(0);
    await expect(mainWindow.getByRole('heading', { name: 'Recent Captures' })).toHaveCount(0);
    await expect(mainWindow.getByRole('button', { name: 'Open Settings' })).toHaveCount(0);
    await expect(mainWindow.getByRole('button', { name: 'Open Session History' })).toHaveCount(0);
    await expect(mainWindow.getByRole('button', { name: 'Open Review Editor' })).toHaveCount(0);

    const settingsWorkspace = await openWorkspaceView(application, mainWindow, 'Settings');
    await revealSettingsSection(settingsWorkspace, 'Appearance');
    await settingsWorkspace.getByLabel('Theme Mode').selectOption('light');
    await expect.poll(() => settingsWorkspace.evaluate(() =>
      document.documentElement.getAttribute('data-theme'))).toBe('light');
    // The popover follows the theme chosen in the workspace window.
    await expect.poll(() => mainWindow.evaluate(() =>
      document.documentElement.getAttribute('data-theme'))).toBe('light');
    await settingsWorkspace.close();
    await showPopover(application, mainWindow);
    await expect(mainWindow.getByRole('heading', { name: 'Report Ready' })).toBeVisible();

    // The popover opens the workspace on the session that just finished.
    const reviewWindow = await openWorkspaceSurface(
      application,
      () => mainWindow.getByRole('button', { name: 'Open Session in Workspace' }).click(),
    );
    const finishedSession = reviewWindow.getByRole('complementary', { name: 'Sessions' })
      .locator('.ws-list__item[aria-current="true"]');
    await expect(finishedSession).toHaveCount(1);
    await expect(reviewWindow.getByRole('region', { name: 'Session report' }))
      .toContainText(cases[0].comment);

    // Exercise the completed-session editor against the already-saved report.
    // The update must happen in place without losing marked evidence or media.
    await reviewWindow.getByRole('button', { name: 'Edit', exact: true }).click();
    const review = reviewWindow.getByRole('region', { name: 'Review Editor' });
    await expect(review).toBeVisible();
    await expect.poll(() => reviewWindow.evaluate(() =>
      document.documentElement.getAttribute('data-theme'))).toBe('light');
    const reviewScroller = review.locator('.ff-portrait-surface__scroller');
    const feedbackRegion = review.getByRole('region', { name: 'Feedback items' });
    await expect(feedbackRegion).toBeVisible();
    const reviewLayout = await feedbackRegion.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(reviewLayout.scrollWidth).toBeLessThanOrEqual(reviewLayout.clientWidth);
    await expect(review.getByRole('button', { name: 'Back to the report', exact: true }))
      .toBeVisible();
    const reviewThumbnails = review.getByRole('img', { name: /Screenshot \d+/ });
    await expect(reviewThumbnails).toHaveCount(3);
    await expect(review.getByTitle('Click to view full size')).toHaveCount(3);
    await expect.poll(() => reviewThumbnails.evaluateAll((images) => (
      images.every((image) => (image as HTMLImageElement).naturalWidth > 0)
    ))).toBe(true);

    const secondReviewItem = feedbackRegion.getByRole('listitem').nth(1);
    await secondReviewItem.getByRole('button', { name: 'UX Issue', exact: true }).click();
    await secondReviewItem.getByRole('button', { name: 'Bug', exact: true }).click();
    await secondReviewItem.getByRole('button', { name: 'Medium', exact: true }).click();
    await secondReviewItem.getByRole('button', { name: 'High', exact: true }).click();
    const thirdReviewItem = feedbackRegion.getByRole('listitem').nth(2);
    await thirdReviewItem.getByRole('button', { name: 'UX Issue', exact: true }).click();
    await thirdReviewItem.getByRole('button', { name: 'Suggestion', exact: true }).click();
    await thirdReviewItem.getByRole('button', { name: 'Medium', exact: true }).click();
    await thirdReviewItem.getByRole('button', { name: 'Low', exact: true }).click();
    const publicReviewSave = review.getByRole('button', { name: 'Save', exact: true });
    await expect(publicReviewSave).toBeEnabled();
    await publicReviewSave.click();
    await expect(publicReviewSave).toBeDisabled();
    await expect(review.getByText('Unsaved changes', { exact: true })).toBeHidden();
    await expect(review.getByText('3 feedback items', { exact: true })).toBeVisible();
    await reviewScroller.evaluate((element) => { element.scrollTop = 0; });
    await expect.poll(() => reviewScroller.evaluate((element) => element.scrollTop)).toBe(0);
    await expectPublicPortraitScreenshot(reviewWindow, 'review-editor.png', 'review-workspace.png');

    const navigationDraftComment = 'Draft retained while visiting session history.';
    await review.locator('p').filter({ hasText: cases[0].comment }).first().dblclick();
    let draftEditor = reviewWindow.getByPlaceholder('Enter feedback text...');
    await draftEditor.fill(navigationDraftComment);
    await draftEditor.press('Enter');
    await expect(reviewWindow.getByText('Unsaved changes', { exact: true })).toBeVisible();

    const classifiedDraftCard = review.getByRole('listitem').nth(0);
    await classifiedDraftCard.getByRole('button', { name: 'UX Issue', exact: true }).click();
    await classifiedDraftCard.getByRole('button', { name: 'Bug', exact: true }).click();
    await classifiedDraftCard.getByRole('button', { name: 'Medium', exact: true }).click();
    await classifiedDraftCard.getByRole('button', { name: 'High', exact: true }).click();

    const inlineDraftComment = 'Inline draft retained across native navigation.';
    await review.locator('p').filter({ hasText: cases[1].comment }).first().dblclick();
    draftEditor = reviewWindow.getByPlaceholder('Enter feedback text...');
    await draftEditor.fill(inlineDraftComment);

    await expect(reviewWindow.getByText(navigationDraftComment, { exact: true })).toBeVisible();
    await expect(review.getByRole('listitem').nth(0)
      .getByRole('button', { name: 'Bug', exact: true })).toBeVisible();
    await expect(review.getByRole('listitem').nth(0)
      .getByRole('button', { name: 'High', exact: true })).toBeVisible();
    const restoredInlineEditor = reviewWindow.getByPlaceholder('Enter feedback text...');
    await expect(restoredInlineEditor).toHaveValue(inlineDraftComment);
    await restoredInlineEditor.press('Escape');
    const restoredInlineCard = review.getByRole('listitem').filter({ hasText: cases[1].comment });
    await expect(reviewWindow.getByText(cases[1].comment, { exact: true })).toBeVisible();
    await expect(reviewWindow.getByText(inlineDraftComment, { exact: true })).toBeHidden();
    expect(await reviewItemFocusState(restoredInlineCard)).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    const lightContrast = await measureReviewContrast(review, navigationDraftComment);
    expect(lightContrast.shellOpaque).toBe(true);
    expect(lightContrast.shellMatchesTheme).toBe(true);
    expect(lightContrast.bodyContrast).toBeGreaterThanOrEqual(4.5);
    expect(lightContrast.footerContrast).toBeGreaterThanOrEqual(4.5);
    await expect.poll(() => review.locator('.ff-list-item-enter').last().evaluate((element) =>
      getComputedStyle(element).opacity)).toBe('1');
    expect(await seriousAccessibilityViolations(reviewWindow)).toEqual([]);

    const feedbackItems = review.getByRole('listitem');
    await expect(feedbackItems).toHaveCount(3);
    const firstFeedback = feedbackItems.nth(0);
    await firstFeedback.focus();
    await expect(firstFeedback).toBeFocused();
    await expect(firstFeedback).toHaveAttribute('aria-current', 'true');
    const focusAppearance = await firstFeedback.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    expect(focusAppearance).toEqual({ outlineStyle: 'solid', outlineWidth: '2px' });
    await reviewWindow.keyboard.press('ArrowDown');
    await expect(feedbackItems.nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(feedbackItems.nth(1)).toBeFocused();
    await reviewWindow.keyboard.press('ArrowUp');
    await expect(feedbackItems.nth(0)).toHaveAttribute('aria-current', 'true');
    await expect(feedbackItems.nth(0)).toBeFocused();

    const firstMore = firstFeedback.getByRole('button', {
      name: 'More actions for feedback FB-001',
    });
    await expect(firstMore).toBeVisible();
    await firstMore.focus();
    await reviewWindow.keyboard.press('Enter');
    let feedbackMenu = firstFeedback.getByRole('menu', { name: 'Feedback actions for FB-001' });
    await expect(feedbackMenu).toBeVisible();
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Move Up' })).toBeDisabled();
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Move Down' })).toBeEnabled();
    const reviewViewport = await viewportSize(reviewWindow);
    const feedbackMenuBox = await feedbackMenu.boundingBox();
    expect(feedbackMenuBox).not.toBeNull();
    expect(feedbackMenuBox!.x).toBeGreaterThanOrEqual(0);
    expect(feedbackMenuBox!.x + feedbackMenuBox!.width).toBeLessThanOrEqual(reviewViewport.width);
    expect(feedbackMenuBox!.y).toBeGreaterThanOrEqual(0);
    expect(feedbackMenuBox!.y + feedbackMenuBox!.height).toBeLessThanOrEqual(reviewViewport.height);
    await reviewWindow.keyboard.press('End');
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await reviewWindow.keyboard.press('Home');
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await reviewWindow.keyboard.press('ArrowUp');
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await reviewWindow.keyboard.press('ArrowDown');
    await expect(feedbackMenu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await reviewWindow.keyboard.press('Escape');
    await expect(feedbackMenu).toBeHidden();
    await expect(firstMore).toBeFocused();

    await firstMore.press('Enter');
    feedbackMenu = firstFeedback.getByRole('menu', { name: 'Feedback actions for FB-001' });
    await feedbackMenu.getByRole('menuitem', { name: 'Move Down' }).click();
    await expect(feedbackItems.nth(0)).toContainText(cases[1].comment);
    await expect(feedbackItems.nth(1)).toContainText(navigationDraftComment);
    await expect(feedbackItems.nth(1)).toHaveAttribute('aria-current', 'true');
    expect(await reviewItemFocusState(feedbackItems.nth(1))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    const movedMore = feedbackItems.nth(1).getByRole('button', {
      name: 'More actions for feedback FB-002',
    });
    await movedMore.click();
    await feedbackItems.nth(1)
      .getByRole('menu', { name: 'Feedback actions for FB-002' })
      .getByRole('menuitem', { name: 'Move Up' })
      .click();
    await expect(feedbackItems.nth(0)).toContainText(navigationDraftComment);
    await expect(feedbackItems.nth(0)).toHaveAttribute('aria-current', 'true');
    expect(await reviewItemFocusState(feedbackItems.nth(0))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    await feedbackItems.nth(0)
      .getByRole('button', { name: 'More actions for feedback FB-001' })
      .click();
    await feedbackItems.nth(0)
      .getByRole('menu', { name: 'Feedback actions for FB-001' })
      .getByRole('menuitem', { name: 'Edit' })
      .click();
    await expect(reviewWindow.getByPlaceholder('Enter feedback text...')).toBeFocused();
    await reviewWindow.keyboard.press('Escape');
    await expect(reviewWindow.getByText(navigationDraftComment, { exact: true })).toBeVisible();
    expect(await reviewItemFocusState(feedbackItems.nth(0))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    const thirdFeedback = feedbackItems.nth(2);
    await thirdFeedback
      .getByRole('button', { name: 'More actions for feedback FB-003' })
      .click();
    await thirdFeedback
      .getByRole('menu', { name: 'Feedback actions for FB-003' })
      .getByRole('menuitem', { name: 'Delete' })
      .click();
    await expect(feedbackItems).toHaveCount(2);
    expect(await reviewItemFocusState(feedbackItems.nth(1))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });
    await expect(reviewWindow.getByText('Deleted FB-003', { exact: true })).toBeVisible();
    await reviewWindow.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(feedbackItems).toHaveCount(3);
    await expect(feedbackItems.nth(2)).toContainText(cases[2].comment);
    expect(await reviewItemFocusState(feedbackItems.nth(2))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    // Keyboard deletion follows the same nearest-neighbor focus contract.
    await reviewWindow.keyboard.press('Delete');
    await expect(feedbackItems).toHaveCount(2);
    expect(await reviewItemFocusState(feedbackItems.nth(1))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });
    await reviewWindow.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(feedbackItems).toHaveCount(3);
    expect(await reviewItemFocusState(feedbackItems.nth(2))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    // Deleting the first item chooses the next item at the same index.
    await feedbackItems.nth(0).focus();
    await reviewWindow.keyboard.press('Delete');
    await expect(feedbackItems).toHaveCount(2);
    expect(await reviewItemFocusState(feedbackItems.nth(0))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });
    await reviewWindow.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(feedbackItems).toHaveCount(3);
    expect(await reviewItemFocusState(feedbackItems.nth(0))).toEqual({
      focused: true,
      ariaCurrent: 'true',
      tabIndex: 0,
    });

    // With no surviving cards, focus falls back to a safe Review control.
    await reviewWindow.keyboard.press('Delete');
    await expect(feedbackItems).toHaveCount(2);
    await feedbackItems.nth(0).focus();
    await reviewWindow.keyboard.press('Delete');
    await expect(feedbackItems).toHaveCount(1);
    await feedbackItems.nth(0).focus();
    await reviewWindow.keyboard.press('Delete');
    await expect(feedbackItems).toHaveCount(0);
    expect(await review.getByRole('button', { name: 'Preview', exact: true }).evaluate(
      (element) => document.activeElement === element,
    )).toBe(true);

    for (const expectedCount of [1, 2, 3]) {
      await reviewWindow.getByRole('button', { name: 'Undo', exact: true }).last().click();
      await expect(feedbackItems).toHaveCount(expectedCount);
      const restoredItem = feedbackItems.nth(0);
      expect(await reviewItemFocusState(restoredItem)).toEqual({
        focused: true,
        ariaCurrent: 'true',
        tabIndex: 0,
      });
    }

    await expect(reviewWindow.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    const reviewActions = await Promise.all(
      ['Open Folder', 'Copy', 'Save', 'Close'].map(async (name) => {
        const box = await reviewWindow.getByRole('button', { name, exact: true }).boundingBox();
        expect(box, `${name} should have a visible review-toolbar box`).not.toBeNull();
        return box!;
      }),
    );
    for (const action of reviewActions) {
      expect(action.x).toBeGreaterThanOrEqual(0);
      expect(action.x + action.width).toBeLessThanOrEqual(reviewViewport.width);
      expect(action.y).toBeGreaterThanOrEqual(0);
      expect(action.y + action.height).toBeLessThanOrEqual(reviewViewport.height);
    }
    const previewButton = review.getByRole('button', { name: 'Preview', exact: true });
    await expect(previewButton).toHaveAttribute('aria-expanded', 'false');
    await previewButton.click();
    await expect(previewButton).toHaveAttribute('aria-expanded', 'true');
    await expect(review.getByLabel('Markdown report preview')).toBeVisible();
    await previewButton.click();

    const invokingThumbnail = review.locator('button[title="Click to view full size"]').first();
    await invokingThumbnail.click();
    const lightbox = reviewWindow.getByRole('dialog', { name: 'Screenshot preview' });
    await expect(lightbox).toBeVisible();
    const lightboxBox = await lightbox.boundingBox();
    expect(lightboxBox).not.toBeNull();
    expect(lightboxBox!.x).toBeGreaterThanOrEqual(12);
    expect(lightboxBox!.y).toBeGreaterThanOrEqual(12);
    expect(lightboxBox!.x + lightboxBox!.width).toBeLessThanOrEqual(reviewViewport.width - 12);
    expect(lightboxBox!.y + lightboxBox!.height).toBeLessThanOrEqual(reviewViewport.height - 12);
    const lightboxClose = lightbox.getByRole('button', { name: 'Close screenshot preview' });
    await expect(lightboxClose).toBeFocused();
    await reviewWindow.keyboard.press('Tab');
    await expect(lightboxClose).toBeFocused();
    await reviewWindow.keyboard.press('Shift+Tab');
    await expect(lightboxClose).toBeFocused();
    expect(await seriousAccessibilityViolations(reviewWindow)).toEqual([]);
    await reviewWindow.keyboard.press('Escape');
    await expect(lightbox).toBeHidden();
    await expect(invokingThumbnail).toBeFocused();
    await expect.poll(() => review.locator('.ff-list-item-enter').last().evaluate((element) =>
      getComputedStyle(element).opacity)).toBe('1');
    expect(await seriousAccessibilityViolations(reviewWindow)).toEqual([]);
    await reviewWindow.locator('p').filter({ hasText: navigationDraftComment }).first().dblclick();
    const editor = reviewWindow.getByPlaceholder('Enter feedback text...');
    const editedComment = 'Edited review: the primary action fails contrast requirements.';
    await editor.fill(editedComment);
    await editor.press('Enter');
    await expect(reviewWindow.getByText('Unsaved changes', { exact: true })).toBeVisible();
    const reviewSaveButton = reviewWindow.getByRole('button', { name: 'Save', exact: true });
    await reviewSaveButton.click();
    await reviewWindow.waitForTimeout(150);
    await expect(reviewWindow.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();

    const newerComment = 'Newer draft created while snapshot A is saving.';
    await reviewWindow.locator('p').filter({ hasText: editedComment }).first().dblclick();
    const newerEditor = reviewWindow.getByPlaceholder('Enter feedback text...');
    await newerEditor.fill(newerComment);
    await newerEditor.press('Enter');
    await expect(reviewWindow.getByText('Unsaved changes', { exact: true })).toBeVisible();
    await expect(reviewSaveButton).toBeEnabled();
    await reviewSaveButton.click();
    await expect.poll(async () => {
      const updated = await readFile(reportPath, 'utf8');
      return updated.includes(newerComment);
    }).toBe(true);
    await expect(reviewSaveButton).toBeDisabled();

    const updatedReport = await readFile(reportPath, 'utf8');
    const updatedMetadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      itemCount: number;
      screenshotCount: number;
      reviewFeedbackItems: Array<{
        transcription: string;
        category?: string;
        severity?: string;
      }>;
      markedIssues: Array<{ comment?: string; screenshotPath?: string }>;
    };
    expect(occurrences(updatedReport, cases[0].comment)).toBe(0);
    expect(updatedReport).toContain(newerComment);
    expect(updatedReport).toContain('./session-recording.webm');
    expect(updatedReport).toContain('./session-audio.wav');
    for (const [index, issue] of cases.entries()) {
      expect(updatedReport).toContain(index === 0 ? newerComment : issue.comment);
      expect(updatedReport).toContain(
        `./screenshots/marked-issue-${String(index + 1).padStart(3, '0')}.png`,
      );
    }
    expect(updatedMetadata.reviewFeedbackItems[0].transcription).toBe(newerComment);
    expect(updatedMetadata.reviewFeedbackItems[0]).toMatchObject({
      category: 'Bug',
      severity: 'High',
    });
    expect(updatedMetadata.markedIssues).toHaveLength(3);
    expect(updatedMetadata.markedIssues[0].comment).toBe(newerComment);
    expect(updatedMetadata.screenshotCount).toBe(3);
    expect(updatedMetadata.itemCount).toBe(metadata.itemCount);

    // Native drag completion must use the same identity-based move path as the
    // overflow menu. Start from a clean save so this also proves drag marks the
    // draft dirty without shifting selection to a different feedback item.
    let draggedFeedback = feedbackItems.filter({ hasText: newerComment });
    await draggedFeedback.focus();
    await draggedFeedback.dragTo(feedbackItems.nth(1));
    draggedFeedback = feedbackItems.filter({ hasText: newerComment });
    await expect(draggedFeedback).toHaveAttribute('aria-current', 'true');
    await expect(draggedFeedback).toHaveCount(1);
    expect(await feedbackItems.allTextContents()).toEqual(expect.arrayContaining([
      expect.stringContaining(newerComment),
      expect.stringContaining(cases[1].comment),
      expect.stringContaining(cases[2].comment),
    ]));
    await expect(feedbackItems.nth(1)).toContainText(newerComment);
    await expect(reviewWindow.getByText('Unsaved changes', { exact: true })).toBeVisible();
    await expect(reviewSaveButton).toBeEnabled();

    await draggedFeedback.dragTo(feedbackItems.nth(0));
    draggedFeedback = feedbackItems.filter({ hasText: newerComment });
    await expect(feedbackItems.nth(0)).toContainText(newerComment);
    await expect(draggedFeedback).toHaveAttribute('aria-current', 'true');
    await reviewSaveButton.click();
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
        reviewFeedbackItems?: Array<{ id: string }>;
      };
      return saved.reviewFeedbackItems?.map((item) => item.id) ?? [];
    }).toEqual(['marked-issue-001', 'marked-issue-002', 'marked-issue-003']);
    await expect(reviewSaveButton).toBeDisabled();

    // Undo is itself a new draft mutation, even when the deletion has already
    // been persisted. Verify both saves on disk so App's retained draft cannot
    // make this sequence pass from renderer state alone.
    const persistedDeleteTarget = feedbackItems.nth(2);
    await persistedDeleteTarget
      .getByRole('button', { name: 'More actions for feedback FB-003' })
      .click();
    await persistedDeleteTarget
      .getByRole('menu', { name: 'Feedback actions for FB-003' })
      .getByRole('menuitem', { name: 'Delete' })
      .click();
    await expect(feedbackItems).toHaveCount(2);
    await expect(reviewSaveButton).toBeEnabled();
    await reviewSaveButton.click();
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
        reviewFeedbackItems?: Array<{ id: string }>;
      };
      return saved.reviewFeedbackItems?.map((item) => item.id) ?? [];
    }).toEqual(['marked-issue-001', 'marked-issue-002']);
    await expect(reviewSaveButton).toBeDisabled();

    await reviewWindow.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(feedbackItems).toHaveCount(3);
    await expect(feedbackItems.nth(2)).toContainText(cases[2].comment);
    await expect(reviewWindow.getByText('Unsaved changes', { exact: true })).toBeVisible();
    await expect(reviewSaveButton).toBeEnabled();
    await reviewSaveButton.click();
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
        reviewFeedbackItems?: Array<{ id: string }>;
      };
      return saved.reviewFeedbackItems?.map((item) => item.id) ?? [];
    }).toEqual(['marked-issue-001', 'marked-issue-002', 'marked-issue-003']);
    await expect(reviewSaveButton).toBeDisabled();

    await reviewWindow.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(review).toBeHidden();
    await expect(reviewWindow.getByRole('region', { name: 'Session report' }))
      .toContainText(newerComment);
    await reviewWindow.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(review.getByRole('listitem')).toHaveCount(3);
    await reviewWindow.getByRole('button', { name: 'Close', exact: true }).click();
    await reviewWindow.close();
    await showPopover(application, mainWindow);

    const historyWindow = await openWorkspaceView(application, mainWindow, 'History');
    const history = historyWindow.getByRole('region', { name: 'Session History' });
    await expect(history).toBeVisible();
    await expect(history.getByText('1 session', { exact: true })).toBeVisible();
    const historyRow = history.getByRole('listitem').filter({
      hasText: `${metadata.itemCount} ${metadata.itemCount === 1 ? 'item' : 'items'}`,
    });
    await expect(historyRow).toBeVisible();
    await expect(historyRow.getByText(String(metadata.screenshotCount), { exact: true })).toBeVisible();
    await expect(historyRow.getByRole('button', { name: 'Open session' })).toBeVisible();
    await historyRow.click();
    await expect(history.getByText('1 selected', { exact: true })).toBeVisible();
    const moreActions = historyRow.getByRole('button', { name: 'More actions for session' });
    await moreActions.focus();
    await historyWindow.keyboard.press('Enter');
    const actionMenu = historyWindow.getByRole('menu', { name: 'Session actions' });
    await expect(history).toBeVisible();
    await expect(actionMenu.getByRole('menuitem', { name: 'Open', exact: true })).toBeFocused();
    await expect(actionMenu.getByRole('menuitem', { name: 'Open Folder' })).toBeVisible();
    await expect(actionMenu.getByRole('menuitem', { name: 'Export' })).toBeVisible();
    await expect(actionMenu.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    const menuBox = await actionMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    const historyViewport = await viewportSize(historyWindow);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(historyViewport.width);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(historyViewport.height);
    await historyWindow.keyboard.press('ArrowDown');
    await expect(actionMenu.getByRole('menuitem', { name: 'Open Folder' })).toBeFocused();
    await historyWindow.keyboard.press('ArrowUp');
    await expect(actionMenu.getByRole('menuitem', { name: 'Open', exact: true })).toBeFocused();
    await historyWindow.keyboard.press('ArrowDown');
    await expect(actionMenu.getByRole('menuitem', { name: 'Open Folder' })).toBeFocused();
    await historyWindow.keyboard.press('End');
    await expect(actionMenu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await historyWindow.keyboard.press('Home');
    await expect(actionMenu.getByRole('menuitem', { name: 'Open', exact: true })).toBeFocused();
    await historyWindow.keyboard.press('Escape');
    await expect(actionMenu).toBeHidden();
    await expect(history).toBeVisible();
    await expect(moreActions).toBeFocused();
    await historyRow.focus();
    await historyWindow.keyboard.press('Delete');
    const deleteConfirmation = historyWindow.getByRole('dialog', { name: /Delete 1 session/ });
    await expect(deleteConfirmation).toBeVisible();
    await deleteConfirmation.getByRole('button', { name: 'Cancel' }).click();

    await application.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ success: false, error: 'Folder unavailable for test.' }));
    }, 'markuprx:output:open-folder');
    await moreActions.focus();
    await historyWindow.keyboard.press('Enter');
    await actionMenu.getByRole('menuitem', { name: 'Open Folder' }).click();
    const actionError = history.getByRole('alert');
    await expect(actionError).toContainText('Folder unavailable for test.');

    await application.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ success: true }));
    }, 'markuprx:output:open-folder');
    await moreActions.focus();
    await historyWindow.keyboard.press('Enter');
    await actionMenu.getByRole('menuitem', { name: 'Open Folder' }).click();
    await expect(actionError).toBeHidden();

    await application.evaluate(({ ipcMain }, channels) => {
      ipcMain.removeHandler(channels.openFolder);
      ipcMain.handle(channels.openFolder, () => ({ success: false, error: 'Export folder unavailable for test.' }));
      ipcMain.removeHandler(channels.exportSessions);
      ipcMain.handle(channels.exportSessions, () => ({ success: true, path: '/tmp/exported-sessions.zip' }));
    }, {
      openFolder: 'markuprx:output:open-folder',
      exportSessions: 'markuprx:output:export-sessions',
    });
    await moreActions.focus();
    await historyWindow.keyboard.press('Enter');
    await actionMenu.getByRole('menuitem', { name: 'Export' }).click();
    await expect(actionError).toContainText('Export folder unavailable for test.');

    await showWorkspaceView(historyWindow, 'Sessions');
    await historyWindow.getByRole('button', { name: 'Edit', exact: true }).click();
    await rm(sessionDir, { recursive: true, force: true });
    await historyWindow.locator('p').filter({ hasText: newerComment }).first().dblclick();
    const failedEditor = historyWindow.getByPlaceholder('Enter feedback text...');
    const unsavedComment = 'This edit must remain visible after save fails.';
    await failedEditor.fill(unsavedComment);
    await failedEditor.press('Enter');
    await historyWindow.getByRole('button', { name: 'Save', exact: true }).click();
    const failedSaveAlert = historyWindow.getByRole('alert');
    await expect(failedSaveAlert).toContainText(/save|folder/i);
    await expect(failedSaveAlert.getByRole('button', { name: 'Retry save' })).toBeEnabled();
    await expect(historyWindow.getByText(unsavedComment, { exact: true })).toBeVisible();
    expect(await seriousAccessibilityViolations(historyWindow)).toEqual([]);
  });

  test('writes five QA Assistant README screenshots at their window dimensions @public-screenshot', async () => {
    const entries = await readdir(publicScreenshotRoot).catch(() => []);
    expect(entries).toEqual(expect.arrayContaining([...publicScreenshotNames]));
    const proofEntries = await readdir(publicScreenshotProofRoot).catch(() => []);
    expect(proofEntries.sort()).toEqual(
      publicScreenshotNames.flatMap((name) => [
        `${name}.actual.png`,
        `${name}.sha256`,
      ]).sort(),
    );

    for (const name of publicScreenshotNames) {
      const path = join(publicScreenshotRoot, name);
      const metadata = await sharp(path).metadata();
      expect({
        comments: metadata.comments,
        exif: metadata.exif,
        format: metadata.format,
        iptc: metadata.iptc,
        xmp: metadata.xmp,
      }).toEqual({
        comments: undefined,
        exif: undefined,
        format: 'png',
        iptc: undefined,
        xmp: undefined,
      });
      // Every public surface lives in the workspace window.
      expect(metadata.width).toBeGreaterThanOrEqual(760);
      expect(metadata.height).toBeGreaterThanOrEqual(480);
      const expectedDigest = (await readFile(
        join(publicScreenshotProofRoot, `${name}.sha256`),
        'utf8',
      )).trim();
      const actualCapture = await readFile(
        join(publicScreenshotProofRoot, `${name}.actual.png`),
      );
      expect((await pngPixelDigest(actualCapture)).digest).toBe(expectedDigest);
      expectPerceptuallyEquivalentPng(actualCapture, await readFile(path));
    }
  });
});
