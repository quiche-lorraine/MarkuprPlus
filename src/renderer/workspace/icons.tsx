/**
 * Small line icons for the workspace window.
 *
 * Drawn on a 24-unit grid with a 1.75 stroke in currentColor, so they take the
 * color and size of the text around them. Always decorative: the control that
 * holds one carries its own label.
 */

import React from 'react';

export type IconName =
  | 'sessions'
  | 'history'
  | 'settings'
  | 'shortcuts'
  | 'refresh'
  | 'search'
  | 'edit'
  | 'copy'
  | 'agent'
  | 'folder'
  | 'calendar'
  | 'clock'
  | 'items'
  | 'image'
  | 'close'
  | 'mic'
  | 'report'
  | 'warning'
  | 'empty'
  | 'upload'
  | 'sync'
  | 'link'
  | 'trash';

const PATHS: Record<IconName, React.ReactNode> = {
  sessions: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M7 9h10M7 13h10M7 17h6" />
    </>
  ),
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
      <path d="M3 4v4h4" />
      <path d="M12 8v4l3 2" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  shortcuts: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6.5 10h1M10.5 10h1M14.5 10h1M8 14h8" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3" />
      <path d="M18 3v3.7h-3.7M6 21v-3.7h3.7" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.3-4.3" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="12" height="12" rx="2" />
      <path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" />
    </>
  ),
  agent: (
    <>
      <path d="M12 3.5 13.8 9l5.7.2-4.5 3.4 1.6 5.5L12 14.9l-4.6 3.2L9 12.6 4.5 9.2l5.7-.2L12 3.5Z" />
    </>
  ),
  folder: (
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v6.5A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  items: (
    <>
      <path d="m4 7 1.5 1.5L8.5 5.5M4 14l1.5 1.5 3-3" />
      <path d="M12 7h8M12 14h8" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="10" r="1.75" />
      <path d="m20.5 16-4.5-4.5L6.5 19.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </>
  ),
  report: (
    <>
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  warning: (
    <>
      <path d="M12 4 21 19.5H3L12 4Z" />
      <path d="M12 10v4M12 17v.5" />
    </>
  ),
  upload: (
    <>
      <path d="M7 18.5H6a4 4 0 0 1-.6-7.95A6 6 0 0 1 17 8.5h.5a4.5 4.5 0 0 1 .5 8.97" />
      <path d="M12 20v-8M8.75 15 12 11.75 15.25 15" />
    </>
  ),
  sync: (
    <>
      <path d="M7 18.5H6a4 4 0 0 1-.6-7.95A6 6 0 0 1 17 8.5h.5a4.5 4.5 0 0 1 .5 8.97" />
      <path d="M12 11.5v8M8.75 16.25 12 19.5l3.25-3.25" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9.5 7V4.75h5V7M6.5 7l.9 12.25h9.2L17.5 7" />
      <path d="M10.25 10.75v5M13.75 10.75v5" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </>
  ),
  empty: (
    <>
      <path d="M3.5 13.5 6 6h12l2.5 7.5V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-4.5Z" />
      <path d="M3.5 13.5H9l1 2h4l1-2h5.5" />
    </>
  ),
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }): React.ReactElement {
  return (
    <svg
      className="ws-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
