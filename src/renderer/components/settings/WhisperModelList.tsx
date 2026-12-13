import React, { useCallback, useEffect, useState } from 'react';
import type {
  LocalWhisperModelSetting,
  WhisperModelInfoPayload,
} from '../../../shared/types';
import { isLocalWhisperModel } from '../../../shared/types';
import { useTheme } from '../../hooks/useTheme';
import { styles } from './settingsStyles';

/**
 * Local Whisper models: download, cancel, delete, and choose the default one.
 */
export const WhisperModelList: React.FC<{
  value: LocalWhisperModelSetting;
  onChange: (value: LocalWhisperModelSetting) => void;
}> = ({ value, onChange }) => {
  const { colors } = useTheme();
  const [models, setModels] = useState<WhisperModelInfoPayload[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setModels(await window.markuprx.whisper.getAvailableModels());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to list the Whisper models.');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribers = [
      window.markuprx.whisper.onDownloadProgress(({ model, percent }) => {
        setModels((previous) => previous?.map((info) => (
          info.name === model ? { ...info, isDownloading: true, downloadPercent: percent } : info
        )) ?? previous);
      }),
      window.markuprx.whisper.onDownloadComplete(() => { void refresh(); }),
      window.markuprx.whisper.onDownloadError(({ model, error: message }) => {
        setError(`${model}: ${message}`);
        void refresh();
      }),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [refresh]);

  // The active model follows the default choice.
  useEffect(() => { void refresh(); }, [value, refresh]);

  const download = async (model: string) => {
    setError(null);
    setModels((previous) => previous?.map((info) => (
      info.name === model ? { ...info, isDownloading: true, downloadPercent: 0 } : info
    )) ?? previous);
    const result = await window.markuprx.whisper.downloadModel(model);
    if (!result.success && result.error) setError(`${model}: ${result.error}`);
    await refresh();
  };

  const cancel = async (model: string) => {
    await window.markuprx.whisper.cancelDownload(model);
    await refresh();
  };

  const remove = async (model: string) => {
    if (pendingDelete !== model) {
      setPendingDelete(model);
      return;
    }
    setPendingDelete(null);
    setError(null);
    const result = await window.markuprx.whisper.deleteModel(model);
    if (!result.success) setError(`${model}: ${result.error ?? 'The model could not be deleted.'}`);
    await refresh();
  };

  const downloaded = models?.filter((info) => info.isDownloaded) ?? [];
  const chosenIsMissing = value !== 'auto' && models !== null
    && !downloaded.some((info) => info.name === value);
  const activeModel = models?.find((info) => info.isActive)?.name ?? null;

  return (
    <div style={styles.settingRowVertical}>
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>Default model</span>
          <span style={styles.settingDescription}>
            {activeModel
              ? `Transcriptions use ${activeModel} unless a run names another model.`
              : 'No model is downloaded yet.'}
          </span>
          {chosenIsMissing && (
            <span style={{ ...styles.settingDescription, color: colors.status.warning }}>
              {`${value} is not downloaded: the best downloaded model is used instead.`}
            </span>
          )}
        </div>
        <select
          aria-label="Default Whisper model"
          value={value}
          style={styles.select}
          onChange={(event) => {
            const next = event.target.value;
            if (next === 'auto' || isLocalWhisperModel(next)) onChange(next);
          }}
        >
          <option value="auto">Automatic (best downloaded)</option>
          {(models ?? []).map((info) => (
            <option
              key={info.name}
              value={info.name}
              disabled={!info.isDownloaded && info.name !== value}
            >
              {info.isDownloaded ? info.name : `${info.name} (not downloaded)`}
            </option>
          ))}
        </select>
      </div>

      <ul aria-label="Whisper models" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {(models ?? []).map((info) => (
          <li
            key={info.name}
            data-model={info.name}
            style={{ ...styles.settingRow, borderTop: `1px solid ${colors.border.subtle}` }}
          >
            <div style={styles.settingInfo}>
              <span style={styles.settingLabel}>
                {info.name}
                {info.isActive ? ' · in use' : ''}
              </span>
              <span style={styles.settingDescription}>
                {`${info.sizeMB} MB · ${info.quality} · RAM ${info.ramRequired}`}
                {info.isDownloading
                  ? ` · downloading${info.downloadPercent != null ? ` ${info.downloadPercent}%` : '…'}`
                  : info.isDownloaded ? ' · downloaded' : ''}
              </span>
            </div>
            {info.isDownloading ? (
              <button
                type="button"
                style={styles.secondaryButton}
                aria-label={`Cancel the ${info.name} download`}
                onClick={() => { void cancel(info.name); }}
              >
                Cancel
              </button>
            ) : info.isDownloaded ? (
              <button
                type="button"
                style={pendingDelete === info.name ? styles.dangerButton : styles.secondaryButton}
                aria-label={pendingDelete === info.name
                  ? `Confirm deleting the ${info.name} model`
                  : `Delete the ${info.name} model`}
                onClick={() => { void remove(info.name); }}
                onBlur={() => setPendingDelete((current) => (current === info.name ? null : current))}
              >
                {pendingDelete === info.name ? 'Confirm delete' : 'Delete'}
              </button>
            ) : (
              <button
                type="button"
                style={styles.secondaryButton}
                aria-label={`Download the ${info.name} model`}
                onClick={() => { void download(info.name); }}
              >
                Download
              </button>
            )}
          </li>
        ))}
      </ul>

      {error && (
        <span role="alert" style={{ ...styles.settingDescription, color: colors.status.error }}>
          {error}
        </span>
      )}
    </div>
  );
};
