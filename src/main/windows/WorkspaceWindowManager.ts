/**
 * WorkspaceWindowManager - the permanent workspace window
 *
 * Unlike the popover, this is a regular desktop window: it has a frame, can be
 * resized, is not always on top and shows in the taskbar. Only one instance
 * exists at a time; opening it again focuses the existing window.
 */

import { BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../shared/types';
import type { WorkspaceNavigation } from '../../shared/workspaceNavigation';
import { protectRendererNavigation } from '../security/NavigationGuard';

/** Query parameter value the renderer uses to mount the workspace UI. */
export const WORKSPACE_WINDOW_KIND = 'workspace';

export const WORKSPACE_WINDOW_SIZE = {
  width: 1180,
  height: 760,
  minWidth: 760,
  minHeight: 480,
} as const;

export interface WorkspaceWindowConfig {
  preloadPath: string;
  title: string;
  /** Loads the renderer into the window with the workspace query parameter. */
  load: (window: BrowserWindow) => Promise<void>;
  /** Called once a new window exists, e.g. to attach diagnostics. */
  onCreated?: (window: BrowserWindow) => void;
}

export class WorkspaceWindowManager {
  private window: BrowserWindow | null = null;
  private contentProtected = false;
  /** Navigation waiting for the renderer, which takes it once it has mounted. */
  private pendingNavigation: WorkspaceNavigation | null = null;
  private rendererReady = false;

  constructor(private readonly config: WorkspaceWindowConfig) {}

  /**
   * Opens the workspace window, or brings the existing one to the front, and
   * optionally moves it to a view.
   */
  open(navigation?: WorkspaceNavigation): BrowserWindow {
    const existing = this.getWindow();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      if (navigation) this.navigate(navigation);
      return existing;
    }

    this.rendererReady = false;
    this.pendingNavigation = navigation ?? null;

    const window = new BrowserWindow({
      ...WORKSPACE_WINDOW_SIZE,
      title: this.config.title,
      show: false,
      frame: true,
      resizable: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      webPreferences: {
        preload: this.config.preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    protectRendererNavigation(window.webContents);
    window.setContentProtection(this.contentProtected);

    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.show();
    });
    window.on('closed', () => {
      if (this.window === window) {
        this.window = null;
        this.rendererReady = false;
        this.pendingNavigation = null;
      }
    });
    window.webContents.on('did-start-loading', () => {
      if (this.window === window) this.rendererReady = false;
    });

    this.window = window;
    this.config.onCreated?.(window);
    void this.config.load(window).catch((error: unknown) => {
      console.error('[WorkspaceWindow] Failed to load renderer:', error);
    });
    return window;
  }

  /**
   * Called by the renderer once it listens for navigation events: returns the
   * navigation requested before it was ready, at most once.
   */
  takePendingNavigation(): WorkspaceNavigation | null {
    this.rendererReady = this.getWindow() !== null;
    const navigation = this.pendingNavigation;
    this.pendingNavigation = null;
    return navigation;
  }

  private navigate(navigation: WorkspaceNavigation): void {
    if (this.rendererReady) {
      this.send(IPC_CHANNELS.WORKSPACE_NAVIGATE, navigation);
    } else {
      this.pendingNavigation = navigation;
    }
  }

  /** The live workspace window, or null when it is closed. */
  getWindow(): BrowserWindow | null {
    if (this.window && this.window.isDestroyed()) {
      this.window = null;
    }
    return this.window;
  }

  isOpen(): boolean {
    return this.getWindow() !== null;
  }

  /**
   * Keeps the workspace out of screen recordings while a session records,
   * like the popover, so reviewing notes never ends up in the capture.
   */
  setContentProtection(enabled: boolean): void {
    this.contentProtected = enabled;
    this.getWindow()?.setContentProtection(enabled);
  }

  /** Sends an event to the workspace renderer when the window is open. */
  send(channel: string, payload?: unknown): void {
    this.getWindow()?.webContents.send(channel, payload);
  }

  destroy(): void {
    const window = this.getWindow();
    this.window = null;
    this.rendererReady = false;
    this.pendingNavigation = null;
    window?.destroy();
  }
}
