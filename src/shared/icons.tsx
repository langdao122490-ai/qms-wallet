import React from 'react';

export type IconName =
  | 'home'
  | 'send'
  | 'receive'
  | 'activity'
  | 'smart'
  | 'settings'
  | 'lock'
  | 'copy'
  | 'check'
  | 'chevronDown'
  | 'chevronRight'
  | 'arrowLeft'
  | 'refresh'
  | 'shield'
  | 'external'
  | 'plus'
  | 'edit'
  | 'warning'
  | 'eye'
  | 'eyeOff'
  | 'globe'
  | 'info'
  | 'key'
  | 'sparkle'
  | 'close';

export function AppIcon({ name, size = 20, strokeWidth = 1.8, className }: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'home' && <><path d="M3.5 10.5 12 3l8.5 7.5" /><path d="M5.5 9.5V20h13V9.5" /><path d="M9.5 20v-5.5h5V20" /></>}
      {name === 'send' && <><path d="M7 17 17 7" /><path d="M8 7h9v9" /></>}
      {name === 'receive' && <><path d="M17 7 7 17" /><path d="M15 17H7V9" /></>}
      {name === 'activity' && <><path d="M3.5 12a8.5 8.5 0 1 0 2.3-5.8" /><path d="M3.5 4.5v4h4" /><path d="M12 7.5V12l3 2" /></>}
      {name === 'smart' && <><path d="m12 2.8 8 4.6v9.2l-8 4.6-8-4.6V7.4z" /><path d="m7.8 9.6 4.2 2.4 4.2-2.4" /><path d="M12 12v5" /></>}
      {name === 'settings' && <><path d="M4 7h8" /><path d="M17 7h3" /><circle cx="15" cy="7" r="2" /><path d="M4 17h3" /><path d="M12 17h8" /><circle cx="9.5" cy="17" r="2" /></>}
      {name === 'lock' && <><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /><path d="M12 14v3" /></>}
      {name === 'copy' && <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>}
      {name === 'check' && <path d="m5 12.5 4.5 4.5L19 6.5" />}
      {name === 'chevronDown' && <path d="m6 9 6 6 6-6" />}
      {name === 'chevronRight' && <path d="m9 6 6 6-6 6" />}
      {name === 'arrowLeft' && <><path d="M19 12H5" /><path d="m11 6-6 6 6 6" /></>}
      {name === 'refresh' && <><path d="M20 7v5h-5" /><path d="M19.2 12a7.5 7.5 0 1 1-1.9-5" /></>}
      {name === 'shield' && <><path d="M12 3 4.5 6v5.5c0 4.6 3 7.7 7.5 9.5 4.5-1.8 7.5-4.9 7.5-9.5V6z" /><path d="m8.5 12 2.4 2.4 4.6-5" /></>}
      {name === 'external' && <><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6" /></>}
      {name === 'plus' && <><path d="M12 5v14" /><path d="M5 12h14" /></>}
      {name === 'edit' && <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>}
      {name === 'warning' && <><path d="M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4" /><path d="M12 16.8h.01" /></>}
      {name === 'eye' && <><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.6" /></>}
      {name === 'eyeOff' && <><path d="m3 3 18 18" /><path d="M10.6 6.2c.5-.1.9-.2 1.4-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.2 3.1" /><path d="M6.3 6.4A17 17 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.7 0 3.2-.5 4.5-1.2" /><path d="M10.3 10.3a2.4 2.4 0 0 0 3.4 3.4" /></>}
      {name === 'globe' && <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18" /><path d="M12 3a14 14 0 0 0 0 18" /></>}
      {name === 'info' && <><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.8h.01" /></>}
      {name === 'key' && <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8 3 3-2 2-2-2-2 2 2 2-3 3" /></>}
      {name === 'sparkle' && <><path d="M12 3.5c.5 4.5 2.5 6.5 7 7-4.5.5-6.5 2.5-7 7-.5-4.5-2.5-6.5-7-7 4.5-.5 6.5-2.5 7-7Z" /><path d="M19 16.5c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5Z" /></>}
      {name === 'close' && <><path d="m6 6 12 12" /><path d="M18 6 6 18" /></>}
    </svg>
  );
}
