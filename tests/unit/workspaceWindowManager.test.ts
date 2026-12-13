import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserWindow } from 'electron';
import {
  WorkspaceWindowManager,
  WORKSPACE_WINDOW_SIZE,
} from '../../src/main/windows/WorkspaceWindowManager';

vi.mock('../../src/main/security/NavigationGuard', () => ({
  protectRendererNavigation: vi.fn(),
}));

type MockWindow = ReturnType<typeof makeWindowHandle>;

function makeWindowHandle() {
  const events = new Map<string, () => void>();
  let destroyed = false;
  return {
    events,
    on: vi.fn((event: string, handler: () => void) => { events.set(event, handler); }),
    once: vi.fn((event: string, handler: () => void) => { events.set(event, handler); }),
    show: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    isMinimized: vi.fn(() => false),
    isDestroyed: vi.fn(() => destroyed),
    destroy: vi.fn(() => { destroyed = true; events.get('closed')?.(); }),
    setContentProtection: vi.fn(),
    webContents: { send: vi.fn() },
  };
}

describe('WorkspaceWindowManager', () => {
  let created: MockWindow[];
  let load: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    created = [];
    load = vi.fn(() => Promise.resolve());
    vi.mocked(BrowserWindow).mockImplementation((() => {
      const handle = makeWindowHandle();
      created.push(handle);
      return handle;
    }) as never);
  });

  function manager() {
    return new WorkspaceWindowManager({ preloadPath: '/preload.cjs', title: 'Workspace', load });
  }

  it('creates a framed, resizable window that is not always on top', () => {
    manager().open();

    const options = vi.mocked(BrowserWindow).mock.calls.at(-1)?.[0];
    expect(options).toMatchObject({
      width: WORKSPACE_WINDOW_SIZE.width,
      height: WORKSPACE_WINDOW_SIZE.height,
      frame: true,
      resizable: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      show: false,
    });
    expect(options?.webPreferences).toMatchObject({
      preload: '/preload.cjs',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows the window once it is ready', () => {
    manager().open();
    const window = created[0];

    window.events.get('ready-to-show')?.();

    expect(window.show).toHaveBeenCalled();
  });

  it('keeps a single instance and focuses it when opened again', () => {
    const workspace = manager();
    workspace.open();
    created[0].isMinimized.mockReturnValue(true);

    workspace.open();

    expect(created).toHaveLength(1);
    expect(created[0].restore).toHaveBeenCalled();
    expect(created[0].focus).toHaveBeenCalled();
  });

  it('creates a new window after the previous one was closed', () => {
    const workspace = manager();
    workspace.open();
    created[0].destroy();
    expect(workspace.isOpen()).toBe(false);

    workspace.open();

    expect(created).toHaveLength(2);
    expect(workspace.isOpen()).toBe(true);
  });

  it('applies content protection to open and future windows', () => {
    const workspace = manager();
    workspace.setContentProtection(true);
    workspace.open();
    expect(created[0].setContentProtection).toHaveBeenLastCalledWith(true);

    workspace.setContentProtection(false);
    expect(created[0].setContentProtection).toHaveBeenLastCalledWith(false);
  });

  it('only sends events while a window is open', () => {
    const workspace = manager();
    workspace.send('channel', { a: 1 });
    workspace.open();
    workspace.send('channel', { a: 1 });

    expect(created[0].webContents.send).toHaveBeenCalledTimes(1);
    expect(created[0].webContents.send).toHaveBeenCalledWith('channel', { a: 1 });
  });
});
