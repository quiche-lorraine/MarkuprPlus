/**
 * Linux screen-capture switches.
 *
 * Under X11, Chromium's desktop capturer lists windows and screens directly.
 * Under Wayland it can only reach other applications through the
 * xdg-desktop-portal ScreenCast interface backed by PipeWire, which Chromium
 * enables with the `WebRTCPipeWireCapturer` feature. The app keeps running
 * through XWayland (no ozone switch), so global shortcuts keep working; only
 * the capture backend changes.
 */

export type LinuxDisplayServer = 'wayland' | 'x11' | 'unknown';

export function detectLinuxDisplayServer(env: NodeJS.ProcessEnv): LinuxDisplayServer {
  const sessionType = (env.XDG_SESSION_TYPE || '').toLowerCase();
  if (sessionType === 'wayland') return 'wayland';
  if (sessionType === 'x11') return 'x11';
  if (env.WAYLAND_DISPLAY) return 'wayland';
  if (env.DISPLAY) return 'x11';
  return 'unknown';
}

export const PIPEWIRE_CAPTURER_FEATURE = 'WebRTCPipeWireCapturer';

interface CommandLine {
  getSwitchValue(name: string): string;
  appendSwitch(name: string, value?: string): void;
}

/**
 * Enable the PipeWire capturer on Wayland sessions. Must run before the app
 * is ready. Returns true when the switch was added.
 */
export function configureLinuxScreenCapture(
  commandLine: CommandLine,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== 'linux' || detectLinuxDisplayServer(env) !== 'wayland') return false;

  const existing = commandLine.getSwitchValue('enable-features')
    .split(',')
    .map((feature) => feature.trim())
    .filter(Boolean);
  if (existing.includes(PIPEWIRE_CAPTURER_FEATURE)) return false;

  commandLine.appendSwitch('enable-features', [...existing, PIPEWIRE_CAPTURER_FEATURE].join(','));
  return true;
}
