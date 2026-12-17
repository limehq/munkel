import { MAX_MESSAGE_CHARS } from './message-limits.js';

export const BLOB_KEY_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export const MAX_BLOB_BYTES = 3 * 1024 * 1024;

export const MAX_PAYLOAD_CHARS = 48 * 1024;

export const MAX_CHAT_CHARS = MAX_MESSAGE_CHARS;

export const MAX_IMAGES_PER_MESSAGE = 8;
