import React from 'react';
import { PUBLIC_BRAND_NAME } from '../../../shared/publicBrand';
import type { AppSettings } from '../../../shared/types';
import { SettingsSection, DropdownSetting } from '../primitives';
import { styles } from './settingsStyles';

export const AppearanceTab: React.FC<{
  settings: AppSettings;
  onSettingChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onResetSection: () => void;
}> = ({ settings, onSettingChange, onResetSection }) => (
  <div style={styles.tabContent}>
    <SettingsSection
      title="Theme"
      description={`Choose how ${PUBLIC_BRAND_NAME} looks`}
      onReset={onResetSection}
    >
      <DropdownSetting
        label="Theme Mode"
        description="Match your system or choose a specific theme"
        value={settings.theme}
        options={[
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
        onChange={(value) => onSettingChange('theme', value as 'system' | 'dark' | 'light')}
      />
    </SettingsSection>
  </div>
);
