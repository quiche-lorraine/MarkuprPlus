/**
 * MarkuprX Settings Panel
 *
 * Thin composition shell. State lives in useSettingsPanel hook,
 * primitives in ./primitives/, tabs in ./settings/.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PUBLIC_BRAND_NAME } from '../../shared/publicBrand';
import { PortraitSurface } from './PortraitSurface';
import { GeneralTab, RecordingTab, AppearanceTab, HotkeysTab, ProvidersTab, FeedbackServiceTab, AdvancedTab, SETTINGS_SECTIONS } from './settings';
import type { SettingsSectionId } from './settings';
import { styles } from './settings/settingsStyles';
import { useSettingsPanel } from './settings/useSettingsPanel';

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** A section to scroll to when the page opens. */
  initialSection?: SettingsSectionId;
}

export function settingsSectionElementId(section: SettingsSectionId): string {
  return `markuprx-settings-${section}`;
}

/**
 * All settings on one page: each former tab is a titled group, stacked in
 * order, and the page scrolls to a requested group when it opens.
 */
export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  isOpen,
  onClose,
  initialSection,
}) => {
  const s = useSettingsPanel(isOpen, onClose);
  const pageRef = useRef<HTMLDivElement>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(SETTINGS_SECTIONS[0].id);

  const scrollToSection = useCallback((section: SettingsSectionId) => {
    const group = pageRef.current?.querySelector<HTMLElement>(`#${settingsSectionElementId(section)}`);
    group?.scrollIntoView({ block: 'start' });
    setActiveSection(section);
  }, []);

  // The section menu marks the section at the top of the page.
  useEffect(() => {
    if (!isOpen) return undefined;
    const page = pageRef.current;
    const scroller = page?.closest<HTMLElement>('.ff-portrait-surface__scroller');
    if (!page || !scroller) return undefined;
    const update = () => {
      const top = scroller.getBoundingClientRect().top + 24;
      let current: SettingsSectionId = SETTINGS_SECTIONS[0].id;
      for (const section of SETTINGS_SECTIONS) {
        const element = page.querySelector<HTMLElement>(`#${settingsSectionElementId(section.id)}`);
        if (element && element.getBoundingClientRect().top <= top) current = section.id;
      }
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
        current = SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1].id;
      }
      setActiveSection(current);
    };
    scroller.addEventListener('scroll', update, { passive: true });
    update();
    return () => scroller.removeEventListener('scroll', update);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !initialSection || initialSection === SETTINGS_SECTIONS[0].id) return undefined;
    const frame = requestAnimationFrame(() => scrollToSection(initialSection));
    return () => cancelAnimationFrame(frame);
  }, [isOpen, initialSection, scrollToSection]);

  const handleResetAll = useCallback(async () => {
    const resetSections = [
      s.resetGeneralSection,
      s.resetRecordingSection,
      s.resetAppearanceSection,
      s.resetHotkeysSection,
      s.resetAdvancedSection,
    ];
    for (const resetSection of resetSections) {
      if (!await resetSection()) return;
    }
  }, [
    s,
  ]);

  const renderSectionContent = (section: SettingsSectionId): React.ReactNode => {
    switch (section) {
      case 'general':
        return <GeneralTab settings={s.settings} onSettingChange={s.handleSettingChange} onResetSection={s.resetGeneralSection} />;
      case 'recording':
        return <RecordingTab settings={s.settings} audioDevices={s.audioDevices} onSettingChange={s.handleSettingChange} onResetSection={s.resetRecordingSection} />;
      case 'appearance':
        return <AppearanceTab settings={s.settings} onSettingChange={s.handleSettingChange} onResetSection={s.resetAppearanceSection} />;
      case 'hotkeys':
        return <HotkeysTab settings={s.settings} onHotkeyChange={s.handleHotkeyChange} onResetSection={s.resetHotkeysSection} />;
      case 'providers':
        return (
          <ProvidersTab
            settings={s.settings}
            analysisProviderStatuses={s.analysisProviderStatuses}
            isScanningProviders={s.isScanningProviders}
            onAnalysisModelChange={s.handleAnalysisModelChange}
            onRefreshAnalysisProviders={s.refreshAnalysisProviders}
          />
        );
      case 'feedback-service':
        return <FeedbackServiceTab settings={s.settings} onSettingChange={s.handleSettingChange} />;
      case 'advanced':
        return (
          <AdvancedTab
            settings={s.settings}
            openAiApiKey={s.openAiApiKey}
            anthropicApiKey={s.anthropicApiKey}
            whisperModelStatus={s.whisperModelStatus}
            isRepairingLocalTranscription={s.isRepairingLocalTranscription}
            localTranscriptionError={s.localTranscriptionError}
            onSettingChange={s.handleSettingChange}
            onRepairLocalTranscription={s.handleRepairLocalTranscription}
            onOpenAiApiKeyChange={s.handleOpenAiApiKeyChange}
            onToggleOpenAiApiKeyVisibility={s.handleToggleOpenAiApiKeyVisibility}
            onTestOpenAiApiKey={s.handleTestOpenAiApiKey}
            onAnthropicApiKeyChange={s.handleAnthropicApiKeyChange}
            onToggleAnthropicApiKeyVisibility={s.handleToggleAnthropicApiKeyVisibility}
            onTestAnthropicApiKey={s.handleTestAnthropicApiKey}
            onClearAllData={s.handleClearAllData}
            onExportSettings={s.handleExportSettings}
            onImportSettings={s.handleImportSettings}
            onResetSection={s.resetAdvancedSection}
          />
        );
      default:
        return null;
    }
  };

  if (!isOpen) return null;

  return (
    <PortraitSurface
      title="Settings"
      titleId="markuprx-settings-title"
      subtitle={
        <span
          aria-live="polite"
          role={s.saveStatus === 'error' ? 'alert' : undefined}
          title={s.saveError ?? undefined}
        >
          {s.saveStatus === 'saving'
            ? 'Saving'
            : s.saveStatus === 'saved'
              ? 'Saved'
              : s.saveStatus === 'error'
                ? 'Unable to save'
                : `${PUBLIC_BRAND_NAME} ${s.appVersion ? `v${s.appVersion}` : ''}`}
        </span>
      }
      headerActions={
        !s.analysisProviderViewState.ready ? (
          <button
            type="button"
            style={styles.byokBadge}
            onClick={() => scrollToSection('advanced')}
          >
            AI Setup
          </button>
        ) : undefined
      }
      contentLabel="Settings content"
    >
      <div
        ref={pageRef}
        id="markuprx-settings-panel"
        className="ff-portrait-content"
        style={styles.portraitPanel}
      >
        <div className="ff-settings-layout">
          <nav className="ff-settings-nav" aria-label="Settings sections">
            {SETTINGS_SECTIONS.map((section) => (
              <button
                key={section.id}
                type="button"
                className="ff-settings-nav__item"
                aria-current={activeSection === section.id ? 'true' : undefined}
                onClick={() => scrollToSection(section.id)}
              >
                <span aria-hidden="true" className="ff-settings-nav__icon">{section.icon}</span>
                {section.label}
              </button>
            ))}
          </nav>
          <div style={styles.sectionStack}>
            {SETTINGS_SECTIONS.map((section) => (
              <section
                key={section.id}
                id={settingsSectionElementId(section.id)}
                aria-labelledby={`${settingsSectionElementId(section.id)}-title`}
                style={styles.group}
              >
                <h2 id={`${settingsSectionElementId(section.id)}-title`} style={styles.groupTitle}>
                  <span style={styles.groupIcon}>{section.icon}</span>
                  <span>{section.label}</span>
                </h2>
                {renderSectionContent(section.id)}
              </section>
            ))}
            <div style={styles.portraitEndActions}>
              <button type="button" style={styles.resetAllButton} onClick={handleResetAll}>
                Reset All to Defaults
              </button>
            </div>
          </div>
        </div>
      </div>

      <style>
        {`
          input[type="range"]::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 16px;
            height: 16px;
            border-radius: 50%;
            background: var(--accent-default);
            cursor: pointer;
            border: 2px solid var(--bg-primary);
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
          }

          input[type="range"]::-webkit-slider-runnable-track {
            width: 100%;
            height: 4px;
            background: rgba(124, 137, 160, 0.4);
            border-radius: 2px;
          }

          select {
            -webkit-appearance: none;
            appearance: none;
            background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 5l3 3 3-3' stroke='%238f9db5' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
            background-repeat: no-repeat;
            background-position: right 12px center;
            padding-right: 36px;
          }

          select:focus {
            outline: none;
            border-color: var(--accent-default);
          }

          input[type="color"] {
            -webkit-appearance: none;
            appearance: none;
            border: none;
            width: 32px;
            height: 32px;
            padding: 0;
            cursor: pointer;
          }

          input[type="color"]::-webkit-color-swatch-wrapper {
            padding: 0;
          }

          input[type="color"]::-webkit-color-swatch {
            border: none;
            border-radius: 50%;
          }
        `}
      </style>
    </PortraitSurface>
  );
};

export default SettingsPanel;
