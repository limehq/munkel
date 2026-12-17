import { memberLabel } from '../../shared/member-label';
import type { CircleState, IdentityState } from '../../shared/types';
import type { NotchHistoryEntry } from './useNotchLifecycle';

export function resolveNotchSender(
	entry: NotchHistoryEntry,
	circles: CircleState[],
	identity?: Pick<IdentityState, 'memberId' | 'displayName'> | null,
): string {
	if (!entry.senderMemberId) return entry.sender;
	if (identity?.memberId && entry.senderMemberId === identity.memberId) {
		return memberLabel({ memberId: identity.memberId, displayName: identity.displayName });
	}
	const circle = circles.find((c) => c.code === entry.group);
	const member = circle?.members.find((m) => m.memberId === entry.senderMemberId);
	if (member) return memberLabel(member);
	return entry.sender;
}

export function resolveNotchRecipient(entry: NotchHistoryEntry, circles: CircleState[]): string | undefined {
	if (!entry.recipientMemberId) return undefined;
	const circle = circles.find((c) => c.code === entry.group);
	const member = circle?.members.find((m) => m.memberId === entry.recipientMemberId);
	return memberLabel(member ?? { memberId: entry.recipientMemberId });
}
