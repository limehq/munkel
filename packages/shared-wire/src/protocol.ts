import { z } from 'zod';
import { MAX_PAYLOAD_CHARS } from './wire-constants.js';

export const GROUP_ID_REGEX = /^[a-f0-9]{32}$/;
export const MEMBER_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export { MAX_PAYLOAD_CHARS };

const memberId = z.string().regex(MEMBER_ID_REGEX);

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('send'),
    payload: z.string().min(1).max(MAX_PAYLOAD_CHARS),
    to: memberId.optional(),
  }),
  z.object({ type: z.literal('ping') }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

export type ErrorCode = 'invalid-message' | 'unknown-recipient';

export type ServerMessage =
  | { type: 'welcome'; members: string[] }
  | { type: 'peer-joined'; memberId: string }
  | { type: 'peer-left'; memberId: string }
  | { type: 'message'; from: string; to?: string; payload: string }
  | { type: 'pong' }
  | { type: 'error'; code: ErrorCode; message: string };
