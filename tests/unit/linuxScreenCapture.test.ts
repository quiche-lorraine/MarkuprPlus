import { describe, expect, it } from 'vitest';
import {
  configureLinuxScreenCapture,
  detectLinuxDisplayServer,
  PIPEWIRE_CAPTURER_FEATURE,
} from '../../src/main/platform/linuxScreenCapture';

function fakeCommandLine(initial: Record<string, string> = {}) {
  const switches = { ...initial };
  return {
    switches,
    getSwitchValue: (name: string) => switches[name] ?? '',
    appendSwitch: (name: string, value = '') => {
      switches[name] = value;
    },
  };
}

describe('detectLinuxDisplayServer', () => {
  it('prefers XDG_SESSION_TYPE', () => {
    expect(detectLinuxDisplayServer({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' })).toBe('wayland');
    expect(detectLinuxDisplayServer({ XDG_SESSION_TYPE: 'X11', WAYLAND_DISPLAY: 'wayland-0' })).toBe('x11');
  });

  it('falls back to display variables', () => {
    expect(detectLinuxDisplayServer({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' })).toBe('wayland');
    expect(detectLinuxDisplayServer({ DISPLAY: ':0' })).toBe('x11');
    expect(detectLinuxDisplayServer({})).toBe('unknown');
  });
});

describe('configureLinuxScreenCapture', () => {
  it('enables the PipeWire capturer on Wayland', () => {
    const commandLine = fakeCommandLine();
    expect(configureLinuxScreenCapture(commandLine, 'linux', { XDG_SESSION_TYPE: 'wayland' })).toBe(true);
    expect(commandLine.switches['enable-features']).toBe(PIPEWIRE_CAPTURER_FEATURE);
  });

  it('keeps features that were already enabled', () => {
    const commandLine = fakeCommandLine({ 'enable-features': 'Foo,Bar' });
    configureLinuxScreenCapture(commandLine, 'linux', { XDG_SESSION_TYPE: 'wayland' });
    expect(commandLine.switches['enable-features']).toBe(`Foo,Bar,${PIPEWIRE_CAPTURER_FEATURE}`);
  });

  it('does not add the feature twice', () => {
    const commandLine = fakeCommandLine({ 'enable-features': PIPEWIRE_CAPTURER_FEATURE });
    expect(configureLinuxScreenCapture(commandLine, 'linux', { XDG_SESSION_TYPE: 'wayland' })).toBe(false);
    expect(commandLine.switches['enable-features']).toBe(PIPEWIRE_CAPTURER_FEATURE);
  });

  it('leaves X11, Windows and macOS untouched', () => {
    for (const [platform, env] of [
      ['linux', { XDG_SESSION_TYPE: 'x11' }],
      ['win32', { XDG_SESSION_TYPE: 'wayland' }],
      ['darwin', {}],
    ] as const) {
      const commandLine = fakeCommandLine();
      expect(configureLinuxScreenCapture(commandLine, platform, env)).toBe(false);
      expect(commandLine.switches).toEqual({});
    }
  });
});
