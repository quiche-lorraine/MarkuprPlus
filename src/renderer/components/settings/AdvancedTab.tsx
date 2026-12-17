import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSettings, WhisperModelCheckResult } from '../../../shared/types';
import { useTheme } from '../../hooks/useTheme';
import { SettingsSection, DangerButton } from '../primitives';
import { styles } from './settingsStyles';
import { WhisperModelList } from './WhisperModelList';

export const AdvancedTab: React.FC<{
  settings: AppSettings;
  whisperModelStatus: WhisperModelCheckResult | null;
  isRepairingLocalTranscription: boolean;
  localTranscriptionError: string | null;
  onSettingChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onRepairLocalTranscription: () => void;
  onClearAllData: () => void;
  onExportSettings: () => void;
  onImportSettings: () => void;
  onResetSection: () => void;
}> = ({
  settings,
  whisperModelStatus,
  isRepairingLocalTranscription,
  localTranscriptionError,
  onSettingChange,
  onRepairLocalTranscription,
  onClearAllData,
  onExportSettings,
  onImportSettings,
  onResetSection,
}) => {
  const { colors } = useTheme();
  const [whisperPromptDraft, setWhisperPromptDraft] = useState(settings.localWhisperPrompt);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resizeTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(110, el.scrollHeight)}px`;
  }, []);

  const setTextareaRef = useCallback((el: HTMLTextAreaElement | null) => {
    textareaRef.current = el;
    resizeTextarea(el);
  }, [resizeTextarea]);

  useEffect(() => {
    setWhisperPromptDraft(settings.localWhisperPrompt);
  }, [settings.localWhisperPrompt]);

  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [whisperPromptDraft, resizeTextarea]);

  const saveWhisperPrompt = () => {
    if (whisperPromptDraft !== settings.localWhisperPrompt) {
      onSettingChange('localWhisperPrompt', whisperPromptDraft);
    }
  };

  const downloadStatus = whisperModelStatus?.downloadStatus;
  const downloading = isRepairingLocalTranscription || Boolean(downloadStatus?.isDownloading);
  const downloadError = localTranscriptionError || downloadStatus?.error;
  return (
  <div style={styles.tabContent}>
    <SettingsSection
      title="Local Transcription"
      description="Whisper runs automatically after recording and does not generate the report."
      onReset={onResetSection}
    >
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>
            {whisperModelStatus?.hasAnyModel
              ? 'Local transcription ready'
              : downloading
                ? 'Downloading local transcription model'
                : whisperModelStatus
                ? 'Local transcription needs repair'
                : 'Checking local transcription…'}
          </span>
          <span style={styles.settingDescription}>
            {whisperModelStatus?.hasAnyModel
              ? `Model in use: ${whisperModelStatus.defaultModel ?? whisperModelStatus.downloadedModels[0]}`
              : downloading
                ? `Downloading ${downloadStatus?.model ?? 'tiny'}${downloadStatus?.percent != null ? ` (${downloadStatus.percent}%)` : ''}. You can keep using the app.`
                : whisperModelStatus
                ? `Download the managed ${whisperModelStatus.recommendedModel} model for automatic local transcription.`
                : 'Checking the managed local transcription model.'}
          </span>
          {downloadError && (
            <span style={{ ...styles.settingDescription, color: colors.status.error }}>
              {downloadError}
            </span>
          )}
        </div>
        {whisperModelStatus && !whisperModelStatus.hasAnyModel && (
          <button
            type="button"
            style={styles.secondaryButton}
            onClick={onRepairLocalTranscription}
            disabled={downloading}
          >
            {downloading ? 'Downloading…' : 'Repair local transcription'}
          </button>
        )}
      </div>
      <WhisperModelList
        value={settings.localWhisperModel}
        onChange={(model) => onSettingChange('localWhisperModel', model)}
      />
    </SettingsSection>

    <SettingsSection
      title="Whisper Vocabulary Hints"
      description="Give local Whisper the terms and context you use most often. Changes apply to the next transcription."
    >
      <div style={styles.settingRowVertical}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>Game and UI terminology</span>
          <span style={styles.settingDescription}>
            Add terms such as icon, button, animation, HUD, card, potion, and other project-specific words. Separate terms with commas or sentences.
          </span>
        </div>
        <textarea
          ref={setTextareaRef}
          value={whisperPromptDraft}
          onChange={(event) => {
            setWhisperPromptDraft(event.target.value);
          }}
          onBlur={saveWhisperPrompt}
          maxLength={2000}
          spellCheck={false}
          aria-label="Whisper vocabulary hints"
          style={styles.textarea}
        />
        <span style={styles.settingDescription}>
          {whisperPromptDraft.length}/2000 · This hint is stored locally and sent only to your local Whisper process.
        </span>
      </div>
    </SettingsSection>

    <SettingsSection title="Settings Management">
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>Export Settings</span>
          <span style={styles.settingDescription}>Save your settings to a file</span>
        </div>
        <button style={styles.secondaryButton} onClick={onExportSettings}>
          Export
        </button>
      </div>
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>Import Settings</span>
          <span style={styles.settingDescription}>Load settings from a file</span>
        </div>
        <button style={styles.secondaryButton} onClick={onImportSettings}>
          Import
        </button>
      </div>
    </SettingsSection>

    <SettingsSection title="Danger Zone">
      <DangerButton
        label="Clear All Data"
        description="Delete all sessions, screenshots, and reset settings"
        buttonText="Clear All Data"
        confirmText="Click to confirm deletion"
        onConfirm={onClearAllData}
      />
    </SettingsSection>
  </div>
  );
};
