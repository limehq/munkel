import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface ControlRequest {
  action: string;
  group?: string;
  to?: string;
  text?: string;
  imagePaths?: string[];
}

export interface ControlGroupInfo {
  code: string;
  connected: boolean;
  members: string[];
}

export interface ControlResponse {
  ok: boolean;
  error?: string;
  warning?: string;
  skipped?: Array<{ path: string; reason: string }>;
  groups?: ControlGroupInfo[];
}

function controlConfigDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? homedir(), 'Munkel');
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'munkel');
}

function ensureControlConfigDir(): string {
  const dir = controlConfigDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

export function generatePipeName(username?: string): string {
  const user = username ?? process.env.USERNAME ?? process.env.USER ?? 'default';
  const suffix = randomBytes(16).toString('hex');
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\Munkel-${user}-${suffix}`;
  }
  return join(ensureControlConfigDir(), `control-${suffix}.sock`);
}

export function getControlPipePath(): string {
  return join(controlConfigDir(), 'control.pipe');
}

export function readControlPipeName(): string | null {
  const path = getControlPipePath();
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeControlPipeName(pipeName: string): void {
  const path = getControlPipePath();
  const dir = join(path, '..');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  writeFileSync(path, pipeName, { mode: 0o600 });
}
