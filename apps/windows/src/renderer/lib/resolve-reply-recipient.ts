import type { NotchMessage } from '../../shared/types';

export type ReplyRecipientResult =
	| { ok: true; to?: string }
	| { ok: false; error: string };

export function resolveReplyRecipient(
	message: NotchMessage,
	replyPrivate: boolean,
): ReplyRecipientResult {
	if (!replyPrivate) {
		return { ok: true, to: undefined };
	}
	if (message.isOwn) {
		if (!message.recipientMemberId) {
			return {
				ok: false,
				error: 'Cannot send private reply — recipient unknown.',
			};
		}
		return { ok: true, to: message.recipientMemberId };
	}
	if (!message.senderMemberId) {
		return {
			ok: false,
			error: 'Cannot send private reply — sender unknown.',
		};
	}
	return { ok: true, to: message.senderMemberId };
}
