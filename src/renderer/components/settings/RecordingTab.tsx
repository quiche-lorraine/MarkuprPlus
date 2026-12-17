import React from 'react';
import type { AppSettings, AudioDevice } from '../../../shared/types';
import { SettingsSection, DropdownSetting } from '../primitives';
import { styles } from './settingsStyles';

export const RecordingTab: React.FC<{
  settings: AppSettings;
  audioDevices: AudioDevice[];
  onSettingChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onResetSection: () => void;
}> = ({ settings, audioDevices, onSettingChange, onResetSection }) => (
  <div style={styles.tabContent}>
    <SettingsSection
      title="Recording Behavior"
      description="Customize how recording sessions work"
      onReset={onResetSection}
    >
      <DropdownSetting
        label="Countdown Before Recording"
        description="Give yourself time to prepare"
        value={settings.defaultCountdown}
        options={[
          { value: 0, label: 'No countdown' },
          { value: 3, label: '3 seconds' },
          { value: 5, label: '5 seconds' },
        ]}
        onChange={(value) => onSettingChange('defaultCountdown', Number(value) as 0 | 3 | 5)}
      />
    </SettingsSection>

    <SettingsSection title="Audio Input">
      <DropdownSetting
        label="Microphone"
        description="Select which microphone to use for voice capture"
        value={settings.audioDeviceId || 'default'}
        options={[
          { value: 'default', label: 'System Default' },
          ...audioDevices.map((device) => ({
            value: device.id,
            label: device.name + (device.isDefault ? ' (Default)' : ''),
          })),
        ]}
        onChange={(value) => onSettingChange('audioDeviceId', value === 'default' ? null : String(value))}
      />
    </SettingsSection>
  </div>
);
