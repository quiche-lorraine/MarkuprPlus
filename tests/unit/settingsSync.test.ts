import { describe, expect, it, vi } from 'vitest';
import { connectSettingsSync, SETTINGS_UPDATED_EVENT } from '../../src/renderer/sync/settingsSync';

function makeBridge() {
  let remote: ((notice: Record<string, string>) => void) | null = null;
  const unsubscribe = vi.fn();
  return {
    bridge: {
      broadcastUpdated: vi.fn(),
      onUpdatedElsewhere: vi.fn((callback: (notice: Record<string, string>) => void) => {
        remote = callback;
        return unsubscribe;
      }),
    },
    emitRemote: (notice: Record<string, string>) => remote?.(notice),
    unsubscribe,
  };
}

describe('connectSettingsSync', () => {
  it('forwards local settings changes to the other windows', () => {
    const target = new EventTarget() as unknown as Window;
    const { bridge } = makeBridge();
    connectSettingsSync(bridge, target);

    target.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: { type: 'theme' } }));
    target.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT));

    expect(bridge.broadcastUpdated).toHaveBeenNthCalledWith(1, { type: 'theme' });
    expect(bridge.broadcastUpdated).toHaveBeenNthCalledWith(2, {});
  });

  it('replays remote changes locally without sending them back', () => {
    const target = new EventTarget() as unknown as Window;
    const { bridge, emitRemote } = makeBridge();
    const received = vi.fn();
    target.addEventListener(SETTINGS_UPDATED_EVENT, (event) => {
      received((event as CustomEvent).detail);
    });
    connectSettingsSync(bridge, target);

    emitRemote({ type: 'api-key', provider: 'openai' });

    expect(received).toHaveBeenCalledWith({ type: 'api-key', provider: 'openai', fromOtherWindow: true });
    expect(bridge.broadcastUpdated).not.toHaveBeenCalled();
  });

  it('disconnects both directions', () => {
    const target = new EventTarget() as unknown as Window;
    const { bridge, unsubscribe } = makeBridge();
    const disconnect = connectSettingsSync(bridge, target);

    disconnect();
    target.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: {} }));

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(bridge.broadcastUpdated).not.toHaveBeenCalled();
  });

  it('does nothing without a bridge', () => {
    expect(() => connectSettingsSync(undefined, new EventTarget() as unknown as Window)()).not.toThrow();
  });
});
