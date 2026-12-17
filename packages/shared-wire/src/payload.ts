import { clampMessageText } from './message-limits.js';
import { BLOB_KEY_REGEX, MAX_CHAT_CHARS, MAX_PAYLOAD_CHARS } from './wire-constants.js';
import { bytesToBase64 } from './base64.js';
export { BLOB_KEY_REGEX, MAX_CHAT_CHARS, MAX_PAYLOAD_CHARS };

export type ChatPayload = {
  kind: 'chat';
  text: string;
  sentAt: string;
};

export type PresenceStatus = 'online' | 'dnd' | 'away';

export type ProfilePayload = {
  kind: 'profile';
  displayName: string;
  avatar?: string;
  avatarURL?: string;
  status?: PresenceStatus;
};

export type PresencePayload = {
  kind: 'presence';
  status: PresenceStatus;
};

export interface ImageItem {
  r2Key: string;
  mime: string;
  width: number;
  height: number;
  byteLen: number;
  thumb: string;
}

export interface ImagePayload {
  kind: 'image';
  items: ImageItem[];
  caption: string;
  sentAt: string;
}

export type AppPayload = ChatPayload | ProfilePayload | PresencePayload | ImagePayload;

export class PayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadError';
  }
}

export class PayloadTooLargeError extends PayloadError {}

export function encodeChat(text: string, sentAt: Date = new Date()): ChatPayload {
  return { kind: 'chat', text: clampMessageText(text), sentAt: sentAt.toISOString() };
}

export interface EncodeProfileOptions {
  avatar?: Uint8Array | string;
  avatarURL?: string;
  status?: PresenceStatus;
}

export function encodeProfile(displayName: string, avatar?: Uint8Array | string, status?: PresenceStatus): ProfilePayload;
export function encodeProfile(displayName: string, options?: EncodeProfileOptions): ProfilePayload;
export function encodeProfile(
  displayName: string,
  avatarOrOptions?: Uint8Array | string | EncodeProfileOptions,
  legacyStatus?: PresenceStatus,
): ProfilePayload {
  let avatar: string | undefined;
  let avatarURL: string | undefined;
  let status: PresenceStatus | undefined;
  if (avatarOrOptions !== undefined && typeof avatarOrOptions === 'object' && !(avatarOrOptions instanceof Uint8Array)) {
    avatar = avatarOrOptions.avatar === undefined ? undefined : typeof avatarOrOptions.avatar === 'string' ? avatarOrOptions.avatar : bytesToBase64(avatarOrOptions.avatar);
    avatarURL = avatarOrOptions.avatarURL;
    status = avatarOrOptions.status;
  } else {
    avatar = avatarOrOptions === undefined ? undefined : typeof avatarOrOptions === 'string' ? avatarOrOptions : bytesToBase64(avatarOrOptions);
    status = legacyStatus;
  }
  const payload: ProfilePayload = { kind: 'profile', displayName };
  if (avatar !== undefined) payload.avatar = avatar;
  if (avatarURL !== undefined) payload.avatarURL = avatarURL;
  if (status !== undefined) payload.status = status;
  return payload;
}

function normalizePresenceStatus(value: unknown): PresenceStatus {
  if (value === 'online' || value === 'dnd' || value === 'away') {
    return value;
  }
  return 'online';
}

export function encodeImage(
  items: ImageItem[],
  caption: string,
  sentAt: Date = new Date(),
): ImagePayload {
  return { kind: 'image', items, caption: clampMessageText(caption), sentAt: sentAt.toISOString() };
}

export function encodePresence(status: PresenceStatus): PresencePayload {
  return { kind: 'presence', status };
}

export function assertPayloadFits(json: string): void {
  if (json.length > MAX_PAYLOAD_CHARS) {
    throw new PayloadTooLargeError(
      `Message too long (${json.length} chars; max ${MAX_PAYLOAD_CHARS}).`,
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new PayloadError(`Expected ${field} to be a string`);
  }
}

export function decodePayload(json: string): AppPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new PayloadError('Payload is not valid JSON');
  }

  if (!isObject(parsed) || typeof parsed.kind !== 'string') {
    throw new PayloadError('Payload must be an object with a kind field');
  }

  if (parsed.kind === 'chat') {
    assertString(parsed.text, 'text');
    assertString(parsed.sentAt, 'sentAt');
    if (Number.isNaN(Date.parse(parsed.sentAt))) {
      throw new PayloadError('sentAt must be a valid ISO-8601 timestamp');
    }
    return { kind: 'chat', text: parsed.text, sentAt: parsed.sentAt };
  }

  if (parsed.kind === 'profile') {
    assertString(parsed.displayName, 'displayName');
    if (parsed.avatar !== undefined && typeof parsed.avatar !== 'string') {
      throw new PayloadError('avatar must be a base64 string when present');
    }
    if (parsed.avatarURL !== undefined && typeof parsed.avatarURL !== 'string') {
      throw new PayloadError('avatarURL must be a string when present');
    }
    const payload: ProfilePayload = { kind: 'profile', displayName: parsed.displayName };
    if (parsed.avatar !== undefined) payload.avatar = parsed.avatar;
    if (parsed.avatarURL !== undefined) payload.avatarURL = parsed.avatarURL;
    if (parsed.status !== undefined) {
      payload.status = normalizePresenceStatus(parsed.status);
    }
    return payload;
  }

  if (parsed.kind === 'presence') {
    return { kind: 'presence', status: normalizePresenceStatus(parsed.status) };
  }

  if (parsed.kind === 'image') {
    if (!Array.isArray(parsed.items)) {
      throw new PayloadError('image items must be an array');
    }
    if (parsed.caption !== undefined && parsed.caption !== null && typeof parsed.caption !== 'string') {
      throw new PayloadError('Expected caption to be a string');
    }
    const caption = typeof parsed.caption === 'string' ? parsed.caption : '';
    assertString(parsed.sentAt, 'sentAt');
    if (Number.isNaN(Date.parse(parsed.sentAt))) {
      throw new PayloadError('sentAt must be a valid ISO-8601 timestamp');
    }
    if (parsed.items.length > 8) {
      parsed.items = parsed.items.slice(0, 8);
    }
    const rawItems = parsed.items as unknown[];
    const items: ImageItem[] = rawItems.map((raw: unknown, i: number) => {
      if (!isObject(raw)) {
        throw new PayloadError(`image items[${i}] must be an object`);
      }
      assertString(raw.r2Key, `image items[${i}].r2Key`);
      if (!BLOB_KEY_REGEX.test(raw.r2Key as string)) {
        throw new PayloadError(`image items[${i}].r2Key is malformed`);
      }
      assertString(raw.mime, `image items[${i}].mime`);
      if (typeof raw.width !== 'number' || raw.width <= 0 || !Number.isInteger(raw.width)) {
        throw new PayloadError(`image items[${i}].width must be a positive integer`);
      }
      if (typeof raw.height !== 'number' || raw.height <= 0 || !Number.isInteger(raw.height)) {
        throw new PayloadError(`image items[${i}].height must be a positive integer`);
      }
      if (typeof raw.byteLen !== 'number' || raw.byteLen < 0 || !Number.isInteger(raw.byteLen)) {
        throw new PayloadError(`image items[${i}].byteLen must be a non-negative integer`);
      }
      assertString(raw.thumb, `image items[${i}].thumb`);
      return {
        r2Key: raw.r2Key as string,
        mime: raw.mime as string,
        width: raw.width,
        height: raw.height,
        byteLen: raw.byteLen,
        thumb: raw.thumb as string,
      };
    });
    return { kind: 'image', items, caption, sentAt: parsed.sentAt };
  }

  throw new PayloadError(`Unknown payload kind: ${parsed.kind}`);
}
