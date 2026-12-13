/**
 * Keeps settings in step between the popover and the workspace window.
 *
 * Components announce settings changes with a `markuprx:settings-updated` DOM
 * event inside their own window. This forwards those events to the other
 * windows through the main process, and replays the ones received from other
 * windows locally, marked so they are not forwarded back.
 */

export const SETTINGS_UPDATED_EVENT = 'markuprx:settings-updated';

interface SettingsSyncBridge {
  broadcastUpdated: (notice?: Record<string, unknown>) => void;
  onUpdatedElsewhere: (callback: (notice: Record<string, string>) => void) => () => void;
}

export function connectSettingsSync(
  bridge: SettingsSyncBridge | undefined,
  target: Window = window,
): () => void {
  if (!bridge) return () => {};

  const forward = (event: Event) => {
    const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
    if (detail && detail.fromOtherWindow === true) return;
    bridge.broadcastUpdated(detail ?? {});
  };
  target.addEventListener(SETTINGS_UPDATED_EVENT, forward);

  const unsubscribe = bridge.onUpdatedElsewhere((notice) => {
    target.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, {
      detail: { ...notice, fromOtherWindow: true },
    }));
  });

  return () => {
    target.removeEventListener(SETTINGS_UPDATED_EVENT, forward);
    unsubscribe();
  };
}
