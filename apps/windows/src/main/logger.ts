export const isDebugTray = () => process.env.MUNKEL_DEBUG_TRAY === '1';

const MAX_LOG_STRING_LENGTH = 200;

/**
 * Strips control characters (CR, LF, NUL, C0/DEL) and bounds length so untrusted
 * remote strings cannot forge log lines or bloat logs (CodeQL js/log-injection).
 */
export function sanitizeForLog(value: unknown, maxLength = MAX_LOG_STRING_LENGTH): string {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  const cleaned = raw.replace(/[\r\n\x00-\x1f\x7f]/g, ' ');
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength)}…`;
}

export const debugTray = (...args: unknown[]) => {
  if (isDebugTray()) console.log('[tray]', ...args);
};

export const debugMenu = (...args: unknown[]) => {
  if (isDebugTray()) console.log('[menu]', ...args);
};

export const debugGuard = (...args: unknown[]) => {
  if (isDebugTray()) console.log('[guard]', ...args);
};
