/**
 * Reads, writes and watches the provider configuration file.
 *
 * - The file is created with an empty configuration the first time.
 * - An invalid file never replaces the configuration in use: the last valid
 *   one stays active, and the problems are reported with their location.
 * - Saving validates first, then writes atomically (temporary file + rename).
 * - Edits made to the file by hand are picked up and announced to listeners.
 * - A version 1 file is converted to version 2 and written back; the original
 *   is kept next to it as providers.v1.json.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  PROVIDER_CONFIG_FILE_NAME,
  createDefaultProviderConfig,
  parseProviderConfigText,
  validateProviderConfig,
  type LegacyServiceSelection,
  type ProviderConfig,
  type ProviderConfigIssue,
  type ProviderConfigSaveResult,
  type ProviderConfigState,
} from '../../shared/providerConfig';

export type ProviderConfigListener = (state: ProviderConfigState) => void;

export interface ProviderConfigStoreOptions {
  /** Delay before a change on disk is read, so a burst of writes is read once. */
  debounceMs?: number;
  /**
   * The selections of an install that predates version 2 (its settings), used
   * to fill in the services when a version 1 file, or no file, is found.
   */
  legacySelection?: () => LegacyServiceSelection;
}

export const PROVIDER_CONFIG_V1_BACKUP_NAME = 'providers.v1.json';

export function serializeProviderConfig(config: ProviderConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

export class ProviderConfigStore {
  readonly filePath: string;
  private config: ProviderConfig = createDefaultProviderConfig();
  private issues: ProviderConfigIssue[] = [];
  private listeners = new Set<ProviderConfigListener>();
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private lastWrittenText: string | null = null;
  private readonly debounceMs: number;
  private readonly legacySelection?: () => LegacyServiceSelection;

  constructor(directory: string, options: ProviderConfigStoreOptions = {}) {
    this.filePath = path.join(directory, PROVIDER_CONFIG_FILE_NAME);
    this.debounceMs = options.debounceMs ?? 200;
    this.legacySelection = options.legacySelection;
  }

  /** Loads the file, creating it when it does not exist. */
  load(): ProviderConfigState {
    if (!fs.existsSync(this.filePath)) {
      const initial = validateProviderConfig({ version: 1 }, this.readLegacySelection());
      const config = initial.ok ? initial.config : createDefaultProviderConfig();
      this.writeFile(config);
      this.config = config;
      this.issues = [];
      return this.getState();
    }
    this.readFromDisk();
    return this.getState();
  }

  getState(): ProviderConfigState {
    return {
      path: this.filePath,
      config: structuredClone(this.config),
      issues: this.issues.map((issue) => ({ ...issue })),
    };
  }

  /** Validates and writes a configuration made in the app. */
  save(value: unknown): ProviderConfigSaveResult {
    const result = validateProviderConfig(value);
    if (!result.ok) {
      return { success: false, issues: result.issues };
    }
    this.writeFile(result.config);
    this.config = result.config;
    this.issues = [];
    const state = this.getState();
    this.emit(state);
    return { success: true, state };
  }

  onChange(listener: ProviderConfigListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts following changes made to the file outside the app. */
  watch(): void {
    if (this.watcher) return;
    const directory = path.dirname(this.filePath);
    const fileName = path.basename(this.filePath);
    try {
      // The directory is watched rather than the file: editors often replace
      // the file (write + rename), which ends a watch on the file itself.
      this.watcher = fs.watch(directory, (_event, changed) => {
        // The atomic write renames a temporary "providers.json.*.tmp" file.
        if (changed && !changed.toString().startsWith(fileName)) return;
        this.scheduleReload();
      });
      this.watcher.on('error', (error) => {
        console.warn('[ProviderConfigStore] Watching the provider file failed:', error);
      });
    } catch (error) {
      console.warn('[ProviderConfigStore] Cannot watch the provider file:', error);
    }
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.watcher?.close();
    this.watcher = null;
    this.listeners.clear();
  }

  /** Reads the file again now; used by the watcher and by tests. */
  reload(): ProviderConfigState {
    const changed = this.readFromDisk();
    const state = this.getState();
    if (changed) {
      this.emit(state);
    }
    return state;
  }

  private scheduleReload(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.reload();
    }, this.debounceMs);
  }

  /** Returns true when the state in use changed. */
  private readFromDisk(): boolean {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        // Deleted, or in the middle of being replaced: keep what is in use.
        return false;
      }
      return this.setIssues([{
        location: '(file)',
        message: `The file cannot be read: ${(error as Error).message}`,
      }]);
    }

    if (text === this.lastWrittenText && this.issues.length === 0) {
      return false;
    }

    const result = parseProviderConfigText(text, this.readLegacySelection());
    if (!result.ok) {
      console.warn(
        '[ProviderConfigStore] The provider file is invalid; keeping the last valid configuration:',
        result.issues,
      );
      return this.setIssues(result.issues);
    }

    const before = serializeProviderConfig(this.config);
    const hadIssues = this.issues.length > 0;
    this.config = result.config;
    this.issues = [];
    this.lastWrittenText = text;
    if (result.migrated) {
      this.writeMigrated(text, result.config);
    }
    return hadIssues || before !== serializeProviderConfig(result.config);
  }

  private readLegacySelection(): LegacyServiceSelection | undefined {
    try {
      return this.legacySelection?.();
    } catch (error) {
      console.warn('[ProviderConfigStore] Could not read the earlier selections:', error);
      return undefined;
    }
  }

  /** Keeps the version 1 text as a backup and writes the converted file. */
  private writeMigrated(original: string, config: ProviderConfig): void {
    try {
      const backup = path.join(path.dirname(this.filePath), PROVIDER_CONFIG_V1_BACKUP_NAME);
      if (!fs.existsSync(backup)) {
        fs.writeFileSync(backup, original, { encoding: 'utf8', mode: 0o600 });
      }
      this.writeFile(config);
      console.log('[ProviderConfigStore] Converted the provider file to version 2.');
    } catch (error) {
      console.warn('[ProviderConfigStore] Could not write the converted provider file:', error);
    }
  }

  private setIssues(issues: ProviderConfigIssue[]): boolean {
    const changed = JSON.stringify(issues) !== JSON.stringify(this.issues);
    this.issues = issues;
    return changed;
  }

  private writeFile(config: ProviderConfig): void {
    const text = serializeProviderConfig(config);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, this.filePath);
    this.lastWrittenText = text;
  }

  private emit(state: ProviderConfigState): void {
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        console.error('[ProviderConfigStore] A listener failed:', error);
      }
    }
  }
}
