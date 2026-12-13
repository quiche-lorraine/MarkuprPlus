/**
 * Where the workspace window should go when it is opened or focused.
 *
 * Shared by the main process (which opens the window) and the workspace
 * renderer (which shows the requested view).
 */

export const WORKSPACE_VIEWS = ['sessions', 'history', 'settings', 'shortcuts'] as const;

export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

export const WORKSPACE_SETTINGS_TABS = [
  'general',
  'recording',
  'appearance',
  'hotkeys',
  'providers',
  'advanced',
] as const;

export type WorkspaceSettingsTab = (typeof WORKSPACE_SETTINGS_TABS)[number];

export interface WorkspaceNavigation {
  view: WorkspaceView;
  /** Session to select, for the sessions view. */
  sessionId?: string;
  /** Settings tab to open, for the settings view. */
  settingsTab?: WorkspaceSettingsTab;
  /** Show the first-run onboarding over the requested view. */
  onboarding?: boolean;
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Returns a clean navigation request, or null when the payload is not one.
 * Unknown fields are dropped; a bad optional field is ignored rather than
 * rejecting the whole request.
 */
export function parseWorkspaceNavigation(value: unknown): WorkspaceNavigation | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (!isOneOf(WORKSPACE_VIEWS, candidate.view)) return null;

  const navigation: WorkspaceNavigation = { view: candidate.view };
  if (typeof candidate.sessionId === 'string' && SESSION_ID_PATTERN.test(candidate.sessionId)) {
    navigation.sessionId = candidate.sessionId;
  }
  if (isOneOf(WORKSPACE_SETTINGS_TABS, candidate.settingsTab)) {
    navigation.settingsTab = candidate.settingsTab;
  }
  if (candidate.onboarding === true) {
    navigation.onboarding = true;
  }
  return navigation;
}
