import React, { useEffect, useState } from 'react';
import type { ProviderConfigState, TranscriptionProviderConfig } from '../../../shared/providerConfig';
import { LOCAL_WHISPER_PROVIDER_ID } from '../../../shared/types';
import { useTheme } from '../../hooks/useTheme';
import { SettingsSection } from '../primitives';
import { styles } from './settingsStyles';

/**
 * Chooses who transcribes recorded narration: local Whisper, or one of the
 * transcription providers declared in providers.json.
 */
export const TranscriptionProviderSelect: React.FC<{
  value: string;
  onChange: (providerId: string) => void;
}> = ({ value, onChange }) => {
  const { colors } = useTheme();
  const [state, setState] = useState<ProviderConfigState | null>(null);

  useEffect(() => {
    const api = window.markuprx?.providers;
    if (!api) return undefined;
    let active = true;
    api.getConfig().then((next) => {
      if (active) setState(next);
    }).catch(() => undefined);
    const unsubscribe = api.onConfigChanged((next) => setState(next));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const providers: TranscriptionProviderConfig[] = state?.config.transcriptionProviders ?? [];
  const selected = providers.find((provider) => provider.id === value);
  const isLocal = value === LOCAL_WHISPER_PROVIDER_ID;
  const isMissing = !isLocal && state !== null && !selected;

  return (
    <SettingsSection
      title="Transcription Provider"
      description="Who transcribes your narration after recording. Local Whisper takes over when a provider fails."
    >
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>Transcribe with</span>
          <span style={styles.settingDescription}>
            {isLocal
              ? 'Narration stays on this computer.'
              : selected
                ? `Narration audio is sent to ${hostOf(selected.baseUrl)} (model ${selected.model}).`
                : 'Checking the provider file…'}
          </span>
          {isMissing && (
            <span style={{ ...styles.settingDescription, color: colors.status.warning }}>
              {`"${value}" is not in the provider file: local Whisper is used instead.`}
            </span>
          )}
          {(state?.issues.length ?? 0) > 0 && (
            <span style={{ ...styles.settingDescription, color: colors.status.warning }}>
              The provider file has errors; the last valid version is used.
            </span>
          )}
        </div>
        <select
          aria-label="Transcription provider"
          value={value}
          style={styles.select}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value={LOCAL_WHISPER_PROVIDER_ID}>Local Whisper</option>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
            </option>
          ))}
          {isMissing && <option value={value}>{`${value} (missing)`}</option>}
        </select>
      </div>
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingDescription}>
            {providers.length === 0
              ? 'Add OpenAI-compatible or Eden AI providers in providers.json.'
              : `${providers.length} provider${providers.length === 1 ? '' : 's'} in providers.json.`}
          </span>
        </div>
        <button
          type="button"
          style={styles.secondaryButton}
          onClick={() => {
            void window.markuprx?.providers?.revealConfigFile();
          }}
        >
          Show provider file
        </button>
      </div>
    </SettingsSection>
  );
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
