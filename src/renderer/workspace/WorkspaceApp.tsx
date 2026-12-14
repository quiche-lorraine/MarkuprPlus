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
import { PUBLIC_BRAND_NAME } from '../../shared/publicBrand';
import { SETTINGS_UPDATED_EVENT } from '../sync/settingsSync';
import { Icon, type IconName } from './icons';
import { SessionsView, type SessionSelectionRequest } from './SessionsView';
import { rebindShortcut, shortcutBindingsFrom } from './shortcutRebind';
import './workspace.css';

const NAVIGATION_ITEMS: ReadonlyArray<{ view: WorkspaceView; label: string; icon: IconName }> = [
  { view: 'sessions', label: 'Sessions', icon: 'sessions' },
  { view: 'history', label: 'History', icon: 'history' },
  { view: 'settings', label: 'Settings', icon: 'settings' },
  { view: 'shortcuts', label: 'Shortcuts', icon: 'shortcuts' },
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

  // Narration is transcribed when a Whisper model is ready or an OpenAI key
  // is saved. The small window only shows a pill; the explanation lives here.
  const [transcriptionReady, setTranscriptionReady] = useState<boolean | null>(null);
  const refreshTranscriptionReady = useCallback(async () => {
    const [hasCapability, hasOpenAiKey] = await Promise.all([
      window.markuprx.whisper?.hasTranscriptionCapability?.().catch(() => false) ?? false,
      window.markuprx.settings?.hasApiKey?.('openai').catch(() => false) ?? false,
    ]);
    setTranscriptionReady(Boolean(hasCapability || hasOpenAiKey));
  }, []);

  useEffect(() => {
    void refreshTranscriptionReady();
    const refresh = () => { void refreshTranscriptionReady(); };
    window.addEventListener(SETTINGS_UPDATED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(SETTINGS_UPDATED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refreshTranscriptionReady]);

  const openTranscriptionSettings = useCallback(() => {
    applyNavigation({ view: 'settings', settingsTab: 'advanced' });
  }, [applyNavigation]);

  return (
    <div className="ws-app">
      <nav className="ws-rail" aria-label="Workspace">
        <p className="ws-rail__brand">
          <span className="ws-rail__mark" aria-hidden="true">QA</span>
          <span>{PUBLIC_BRAND_NAME}</span>
        </p>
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
            <Icon name={item.icon} size={18} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="ws-content">
        {transcriptionReady === false && view !== 'settings' && (
          <aside className="ws-notice" aria-label="Transcription setup">
            <span className="ws-notice__icon"><Icon name="warning" size={18} /></span>
            <p className="ws-notice__text">
              Narration will not be transcribed: no Whisper model is ready and no transcription
              provider is set up. Recording still works.
            </p>
            <button type="button" className="ws-notice__action" onClick={openTranscriptionSettings}>
              Set Up Transcription
            </button>
          </aside>
        )}
        {view === 'sessions' && <SessionsView selectionRequest={selectionRequest} />}

        {view === 'history' && (
          <div className="ws-panel ws-panel--wide">
            <SessionHistory
              isOpen
              onClose={backToSessions}
              onOpenSession={(session) => selectSession(session.id)}
            />
          </div>
        )}

        {view === 'settings' && (
          <div className="ws-panel ws-panel--settings">
            <SettingsPanel
              key={settingsKey}
              isOpen
              onClose={backToSessions}
              initialSection={settingsTab}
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
