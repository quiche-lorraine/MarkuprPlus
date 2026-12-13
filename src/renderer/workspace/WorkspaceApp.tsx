/**
 * WorkspaceApp - the permanent workspace window
 *
 * A regular window with a navigation rail: sessions, history, settings and
 * keyboard shortcuts, plus the first-run onboarding. It never touches
 * microphone capture; recording is driven from the small window.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { HotkeyConfig } from '../../shared/types';
import type {
  WorkspaceNavigation,
  WorkspaceSettingsTab,
  WorkspaceView,
} from '../../shared/workspaceNavigation';
import { KeyboardShortcuts } from '../components/KeyboardShortcuts';
import { Onboarding } from '../components/Onboarding';
import { SessionHistory } from '../components/SessionHistory';
import { SettingsPanel } from '../components/SettingsPanel';
import { SETTINGS_UPDATED_EVENT } from '../sync/settingsSync';
import { SessionsView, type SessionSelectionRequest } from './SessionsView';
import { rebindShortcut, shortcutBindingsFrom } from './shortcutRebind';
import './workspace.css';

const NAVIGATION_ITEMS: ReadonlyArray<{ view: WorkspaceView; label: string }> = [
  { view: 'sessions', label: 'Sessions' },
  { view: 'history', label: 'History' },
  { view: 'settings', label: 'Settings' },
  { view: 'shortcuts', label: 'Shortcuts' },
];

function announceSettingsUpdated(detail: Record<string, string>): void {
  window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail }));
}

export function WorkspaceApp(): React.ReactElement {
  const [view, setView] = useState<WorkspaceView>('sessions');
  const [settingsTab, setSettingsTab] = useState<WorkspaceSettingsTab | undefined>(undefined);
  // Remounts the settings panel so a requested tab applies even when it is open.
  const [settingsKey, setSettingsKey] = useState(0);
  const [selectionRequest, setSelectionRequest] = useState<SessionSelectionRequest | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [hotkeys, setHotkeys] = useState<HotkeyConfig | undefined>(undefined);

  const selectSession = useCallback((sessionId: string) => {
    setView('sessions');
    setSelectionRequest({ sessionId, nonce: Date.now() });
  }, []);

  const applyNavigation = useCallback((navigation: WorkspaceNavigation) => {
    setView(navigation.view);
    if (navigation.view === 'settings') {
      setSettingsTab(navigation.settingsTab);
      setSettingsKey((key) => key + 1);
    }
    if (navigation.sessionId) selectSession(navigation.sessionId);
    if (navigation.onboarding) setShowOnboarding(true);
  }, [selectSession]);

  // Subscribe first, then take what was requested before this window listened.
  useEffect(() => {
    const unsubscribe = window.markuprx.workspace.onNavigate(applyNavigation);
    let cancelled = false;
    window.markuprx.workspace.takePendingNavigation()
      .then((navigation) => {
        if (!cancelled && navigation) applyNavigation(navigation);
      })
      .catch((error: unknown) => {
        console.error('[Workspace] Failed to read the requested view:', error);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applyNavigation]);

  const refreshHotkeys = useCallback(async () => {
    try {
      const settings = await window.markuprx.settings.getAll();
      setHotkeys(settings.hotkeys);
    } catch (error) {
      console.error('[Workspace] Failed to load shortcuts:', error);
    }
  }, []);

  useEffect(() => {
    void refreshHotkeys();
    const onSettingsUpdated = () => { void refreshHotkeys(); };
    window.addEventListener(SETTINGS_UPDATED_EVENT, onSettingsUpdated);
    return () => window.removeEventListener(SETTINGS_UPDATED_EVENT, onSettingsUpdated);
  }, [refreshHotkeys]);

  const handleRebind = useCallback((shortcutId: string, newKeys: string) => (
    rebindShortcut(
      shortcutId,
      newKeys,
      (config) => window.markuprx.hotkeys.updateConfig(config),
      (config) => {
        setHotkeys(config);
        announceSettingsUpdated({ type: 'hotkeys' });
      },
    )
  ), []);

  const finishOnboarding = useCallback(() => {
    setShowOnboarding(false);
    window.markuprx.setSettings({ hasCompletedOnboarding: true })
      .then(() => announceSettingsUpdated({ type: 'onboarding' }))
      .catch((error: unknown) => {
        console.error('[Workspace] Failed to save onboarding completion:', error);
      });
  }, []);

  const backToSessions = useCallback(() => setView('sessions'), []);

  return (
    <div className="ws-app">
      <nav className="ws-rail" aria-label="Workspace">
        {NAVIGATION_ITEMS.map((item) => (
          <button
            key={item.view}
            type="button"
            className={`ws-rail__item${view === item.view ? ' is-active' : ''}`}
            aria-current={view === item.view ? 'page' : undefined}
            onClick={() => {
              if (item.view === 'settings') setSettingsTab(undefined);
              setView(item.view);
            }}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="ws-content">
        {view === 'sessions' && <SessionsView selectionRequest={selectionRequest} />}

        {view === 'history' && (
          <div className="ws-panel">
            <SessionHistory
              isOpen
              onClose={backToSessions}
              onOpenSession={(session) => selectSession(session.id)}
            />
          </div>
        )}

        {view === 'settings' && (
          <div className="ws-panel">
            <SettingsPanel
              key={settingsKey}
              isOpen
              onClose={backToSessions}
              initialTab={settingsTab}
            />
          </div>
        )}

        {view === 'shortcuts' && (
          <div className="ws-panel">
            <KeyboardShortcuts
              isOpen
              onClose={backToSessions}
              customBindings={shortcutBindingsFrom(hotkeys)}
              onRebind={handleRebind}
            />
          </div>
        )}
      </div>

      {showOnboarding && (
        <Onboarding onComplete={finishOnboarding} onSkip={finishOnboarding} />
      )}
    </div>
  );
}

export default WorkspaceApp;
