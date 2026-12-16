import React, { useCallback, useEffect, useState } from 'react';
import type { AppSettings } from '../../../shared/types';
import { normalizeServiceUrl } from '../../../shared/feedbackService';
import { SettingsSection, ToggleSetting } from '../primitives';
import { styles } from './settingsStyles';

type ConnectionState =
  | { kind: 'idle' }
  | { kind: 'testing' }
  | { kind: 'ok'; login: string }
  | { kind: 'error'; message: string };

/**
 * Settings for the hosted feedback service (qa-assistant-web): its address,
 * the API token kept in the system keychain, and automatic sending.
 */
export const FeedbackServiceTab: React.FC<{
  settings: AppSettings;
  onSettingChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}> = ({ settings, onSettingChange }) => {
  const [urlDraft, setUrlDraft] = useState(settings.feedbackServiceUrl);
  const [tokenDraft, setTokenDraft] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>({ kind: 'idle' });
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    setUrlDraft(settings.feedbackServiceUrl);
  }, [settings.feedbackServiceUrl]);

  useEffect(() => {
    void window.markuprx.feedbackService.hasToken().then(setHasToken);
  }, []);

  const urlInvalid = urlDraft.trim().length > 0 && normalizeServiceUrl(urlDraft) === null;
  const configured = settings.feedbackServiceUrl.length > 0 && hasToken;

  const saveUrl = useCallback(() => {
    const trimmed = urlDraft.trim();
    if (trimmed.length === 0) {
      onSettingChange('feedbackServiceUrl', '');
      return;
    }
    const normalized = normalizeServiceUrl(trimmed);
    if (normalized !== null && normalized !== settings.feedbackServiceUrl) {
      setUrlDraft(normalized);
      onSettingChange('feedbackServiceUrl', normalized);
      setConnection({ kind: 'idle' });
    }
  }, [onSettingChange, settings.feedbackServiceUrl, urlDraft]);

  const testConnection = useCallback(async () => {
    saveUrl();
    setConnection({ kind: 'testing' });
    const token = tokenDraft.trim();
    const result = await window.markuprx.feedbackService.testConnection(
      urlDraft.trim(),
      token.length > 0 ? token : undefined,
    );
    if (!result.ok) {
      setConnection({ kind: 'error', message: result.error ?? 'The connection failed.' });
      return;
    }
    if (token.length > 0) {
      const saved = await window.markuprx.feedbackService.setToken(token);
      if (!saved) {
        setConnection({ kind: 'error', message: 'The token could not be saved in the system keychain.' });
        return;
      }
      setTokenDraft('');
      setHasToken(true);
    }
    setConnection({ kind: 'ok', login: result.login ?? '' });
  }, [saveUrl, tokenDraft, urlDraft]);

  const forgetToken = useCallback(async () => {
    await window.markuprx.feedbackService.deleteToken();
    setHasToken(false);
    setConnection({ kind: 'idle' });
  }, []);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    setSyncMessage(null);
    const result = await window.markuprx.feedbackService.sync();
    setSyncing(false);
    if (!result.ok) {
      setSyncMessage(result.error ?? 'The sync failed.');
    } else if (!result.updated) {
      setSyncMessage('Statuses are up to date');
    } else {
      setSyncMessage(`${result.updated} session(s) updated from the service`);
    }
  }, []);

  const canTest = !urlInvalid && urlDraft.trim().length > 0 && (hasToken || tokenDraft.trim().length > 0);

  return (
    <div style={styles.tabContent}>
      <SettingsSection
        title="Connection"
        description="Send sessions to your QA Assistant Web service to read them from anywhere and let an agent process them. Videos stay on this computer."
      >
        <div style={styles.settingRowVertical}>
          <div style={styles.settingInfo}>
            <label htmlFor="feedback-service-url" style={styles.settingLabel}>Service address</label>
            <span style={styles.settingDescription}>For example https://qa.example.com</span>
          </div>
          <input
            id="feedback-service-url"
            type="url"
            value={urlDraft}
            placeholder="https://"
            spellCheck={false}
            onChange={(event) => setUrlDraft(event.target.value)}
            onBlur={saveUrl}
            style={{
              ...styles.apiKeyInput,
              padding: '8px 12px',
              borderColor: urlInvalid ? 'var(--status-error)' : 'var(--border-default)',
            }}
          />
          {urlInvalid && (
            <span style={styles.apiKeyError}>Use an https address, without a login, query or #.</span>
          )}
        </div>

        <div style={styles.settingRowVertical}>
          <div style={styles.settingInfo}>
            <label htmlFor="feedback-service-token" style={styles.settingLabel}>API token</label>
            <span style={styles.settingDescription}>
              {hasToken
                ? 'A token is saved in the system keychain. Paste a new one to replace it.'
                : 'Create a token in the web interface, under API tokens.'}
            </span>
          </div>
          <div style={styles.apiKeyContainer}>
            <div style={styles.apiKeyInputWrapper}>
              <input
                id="feedback-service-token"
                type="password"
                value={tokenDraft}
                placeholder={hasToken ? '••••••••' : 'qaw_…'}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setTokenDraft(event.target.value)}
                style={{ ...styles.apiKeyInput, padding: '8px 12px' }}
              />
            </div>
            <button
              type="button"
              style={{
                ...styles.apiKeyTestButton,
                opacity: canTest ? 1 : 0.5,
                cursor: canTest ? 'pointer' : 'not-allowed',
              }}
              onClick={() => void testConnection()}
              disabled={!canTest || connection.kind === 'testing'}
            >
              {connection.kind === 'testing' ? 'Testing…' : 'Test Connection'}
            </button>
          </div>
          {connection.kind === 'ok' && (
            <span style={styles.apiKeySuccess}>
              {connection.login ? `Connected as ${connection.login}` : 'Connected'}
            </span>
          )}
          {connection.kind === 'error' && <span style={styles.apiKeyError}>{connection.message}</span>}
          {hasToken && (
            <div>
              <button type="button" style={styles.secondaryButton} onClick={() => void forgetToken()}>
                Forget Token
              </button>
            </div>
          )}
        </div>
      </SettingsSection>

      <SettingsSection title="Sending">
        <ToggleSetting
          label="Send each finished session automatically"
          description="Report, transcript and screenshots are sent when the recording stops. You can also send a session from its page."
          value={settings.feedbackServiceAutoUpload}
          onChange={(value) => onSettingChange('feedbackServiceAutoUpload', value)}
          disabled={!configured}
        />
        <div style={styles.settingRow}>
          <div style={styles.settingInfo}>
            <span style={styles.settingLabel}>Statuses</span>
            <span style={styles.settingDescription}>
              {syncMessage ?? 'Statuses changed on the service are fetched every 5 minutes.'}
            </span>
          </div>
          <button
            type="button"
            style={{ ...styles.secondaryButton, opacity: configured ? 1 : 0.5 }}
            onClick={() => void syncNow()}
            disabled={!configured || syncing}
          >
            {syncing ? 'Syncing…' : 'Sync Now'}
          </button>
        </div>
      </SettingsSection>
    </div>
  );
};
