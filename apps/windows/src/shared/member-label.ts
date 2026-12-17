export interface MemberLabelInput {
	memberId: string;
	displayName?: string | null;
}

export function memberLabel(member: MemberLabelInput): string {
	const name = member.displayName?.trim();
	if (name) return name;
	return member.memberId.slice(0, 8);
}
