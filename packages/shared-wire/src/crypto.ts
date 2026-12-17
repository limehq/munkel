import { normalizeCircleCode } from './normalize.js';
import { base64ToBytes, bytesToBase64 } from './base64.js';

const encoder = new TextEncoder();

export const MUNKEL_SALT = encoder.encode('munkel-v1');

export class CryptoError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'CryptoError';
    this.cause = cause;
  }
}

async function importCodeMaterial(code: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(code), 'HKDF', false, ['deriveBits']);
}

async function deriveBits(material: CryptoKey, info: string, bits: number): Promise<Uint8Array> {
  const derived = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: MUNKEL_SALT, info: encoder.encode(info) },
    material,
    bits,
  );
  return new Uint8Array(derived);
}

export async function deriveGroupKeys(code: string): Promise<{ groupId: string; messageKey: CryptoKey }> {
  const normalized = normalizeCircleCode(code);
  const material = await importCodeMaterial(normalized);

  const groupIdBytes = await deriveBits(material, 'group-id', 128);
  let groupId: string;
  try {
    groupId = [...groupIdBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  } finally {
    groupIdBytes.fill(0);
  }

  const messageKeyBytes = await deriveBits(material, 'message-key', 256);
  let messageKey: CryptoKey;
  try {
    messageKey = await crypto.subtle.importKey(
      'raw',
      messageKeyBytes.buffer as ArrayBuffer,
      'AES-GCM',
      false,
      ['encrypt', 'decrypt'],
    );
  } finally {
    messageKeyBytes.fill(0);
  }

  return { groupId, messageKey };
}

function toUint8Array(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? encoder.encode(input) : input;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const combined = new Uint8Array(a.length + b.length);
  combined.set(a);
  combined.set(b, a.length);
  return combined;
}

function asBufferSource(data: Uint8Array): BufferSource {
  return data as unknown as BufferSource;
}

async function encryptWithNonce(
  plaintext: Uint8Array,
  messageKey: CryptoKey,
  nonce: Uint8Array,
): Promise<Uint8Array> {
  if (nonce.length !== 12) {
    throw new CryptoError('AES-GCM nonce must be exactly 12 bytes');
  }
  try {
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: asBufferSource(nonce) }, messageKey, asBufferSource(plaintext)),
    );
    return concatBytes(nonce, ciphertext);
  } catch (err) {
    throw new CryptoError('Failed to seal payload', err);
  }
}

export async function seal(plaintext: string | Uint8Array, messageKey: CryptoKey): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  return sealWithNonce(plaintext, messageKey, nonce);
}

export async function sealWithNonce(
  plaintext: string | Uint8Array,
  messageKey: CryptoKey,
  nonce: Uint8Array,
): Promise<string> {
  return bytesToBase64(await encryptWithNonce(toUint8Array(plaintext), messageKey, nonce));
}

export async function sealRaw(plaintext: Uint8Array, messageKey: CryptoKey): Promise<Uint8Array> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  return encryptWithNonce(plaintext, messageKey, nonce);
}

export async function openRaw(payload: Uint8Array, messageKey: CryptoKey): Promise<Uint8Array> {
  if (payload.length < 12 + 16) {
    throw new CryptoError('Payload is too short to contain a nonce and tag');
  }
  const nonce = payload.subarray(0, 12);
  const ciphertextAndTag = payload.subarray(12);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: asBufferSource(nonce) },
      messageKey,
      asBufferSource(ciphertextAndTag),
    );
    return new Uint8Array(plaintext);
  } catch (err) {
    throw new CryptoError('Failed to open payload (bad key or corrupted data)', err);
  }
}

export async function open(payload: string, messageKey: CryptoKey): Promise<string> {
  let combined: Uint8Array;
  try {
    combined = base64ToBytes(payload);
  } catch (err) {
    throw new CryptoError('Payload is not valid base64', err);
  }

  const plaintext = await openRaw(combined, messageKey);
  return new TextDecoder().decode(plaintext);
}
