import { normalizeCircleCode, MAX_IMAGES_PER_MESSAGE } from '../core';
import type { CircleState, SendSource } from '../shared/types';
import { formatSkippedImages } from '../shared/send-result';
import { memberLabel } from '../shared/member-label';
import type { ControlGroupInfo, ControlRequest, ControlResponse } from '@munkel/shared-wire/control';
import type { SendResult } from './group-session';
import { isSafeLocalImagePath } from './image-album-send';

export interface ControlAppState {
	getState(): { circles: CircleState[] };
	sendChat(code: string, text: string, to?: string, source?: SendSource): Promise<SendResult>;
	sendImages(code: string, paths: string[], caption: string, to?: string, source?: SendSource): Promise<SendResult>;
}

const BROADCAST_ALIASES = new Set(['all', '*']);
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'heif']);

function imageExtension(path: string): string {
	const match = path.match(/\.([^.]+)$/);
	return match ? match[1].toLowerCase() : '';
}

function recipientMatches(
	member: CircleState['members'][number],
	query: string,
): boolean {
	const q = query.toLowerCase();
	return memberLabel(member).toLowerCase() === q || member.memberId.toLowerCase().startsWith(q);
}

function resolveGroup(
	circles: CircleState[],
	query: string,
): CircleState | null {
	const normalized = normalizeCircleCode(query);
	const exact = circles.find((c) => c.code === normalized);
	if (exact) return exact;

	const prefixMatches = circles.filter((c) => c.code.startsWith(normalized));
	if (prefixMatches.length === 1) return prefixMatches[0];
	return null;
}

function snapshotGroup(circle: CircleState): ControlGroupInfo {
	return {
		code: circle.code,
		connected: circle.isConnected,
		members: circle.members.map(memberLabel),
	};
}

type ResolveRecipientResult =
	| { ok: true; circle: CircleState; recipientId?: string }
	| { ok: false; response: ControlResponse };

function resolveCircleAndRecipient(
	circles: CircleState[],
	group?: string,
	to?: string,
	isImage = false,
): ResolveRecipientResult {
	const isBroadcast = to ? BROADCAST_ALIASES.has(to.toLowerCase()) : false;

	if (group) {
		const circle = resolveGroup(circles, group);
		if (!circle) {
			return {
				ok: false,
				response: {
					ok: false,
					error: `Unknown or ambiguous channel "${group}" — munkel channels shows them all`,
				},
			};
		}
		let recipientId: string | undefined;
		if (to && !isBroadcast) {
			const matches = circle.members.filter((m) => recipientMatches(m, to));
			if (matches.length !== 1) {
				const problem = matches.length === 0 ? "isn't online" : 'is ambiguous';
				return {
					ok: false,
					response: {
						ok: false,
						error: `"${to}" ${problem} in ${circle.code}`,
					},
				};
			}
			recipientId = matches[0].memberId;
		}
		return { ok: true, circle, recipientId };
	}

	if (!to || isBroadcast) {
		return {
			ok: false,
			response: {
				ok: false,
				error: isImage
					? 'Image broadcast needs a channel — say `munkel <channel> <recipient> …` or use the app'
					: 'Broadcast needs a channel — say `munkel <channel> all …`',
			},
		};
	}

	type Hit = { circle: CircleState; member: CircleState['members'][number] };
	const hits: Hit[] = [];
	for (const circle of circles) {
		for (const member of circle.members) {
			if (recipientMatches(member, to)) {
				hits.push({ circle, member });
			}
		}
	}
	if (hits.length !== 1) {
		if (hits.length === 0) {
			return {
				ok: false,
				response: {
					ok: false,
					error: `No online member matches "${to}" — munkel channels shows who's online`,
				},
			};
		}
		const seen = new Set<string>();
		const candidateCodes: string[] = [];
		const candidateGroups: ControlGroupInfo[] = [];
		for (const { circle } of hits) {
			if (seen.has(circle.code)) continue;
			seen.add(circle.code);
			candidateCodes.push(circle.code);
			candidateGroups.push(snapshotGroup(circle));
		}
		return {
			ok: false,
			response: {
				ok: false,
				error: `"${to}" is in ${candidateCodes.join(', ')} — say \`munkel <channel> ${to} …\``,
				groups: candidateGroups,
			},
		};
	}

	return {
		ok: true,
		circle: hits[0].circle,
		recipientId: hits[0].member.memberId,
	};
}

export function buildControlHandler(
	appState: ControlAppState,
): (request: ControlRequest) => Promise<ControlResponse> {
	return async (request) => {
		if (!request || typeof request !== 'object') {
			return { ok: false, error: 'Invalid request' };
		}
		switch (request.action) {
			case 'groups': {
				const circles = appState.getState().circles;
				return { ok: true, groups: circles.map(snapshotGroup) };
			}

			case 'send': {
				if (request.group !== undefined && typeof request.group !== 'string') {
					return { ok: false, error: 'Invalid group' };
				}
				if (request.to !== undefined && typeof request.to !== 'string') {
					return { ok: false, error: 'Invalid recipient' };
				}
				if (request.text !== undefined && typeof request.text !== 'string') {
					return { ok: false, error: 'Invalid text' };
				}
				if (
					request.imagePaths !== undefined &&
					(!Array.isArray(request.imagePaths) || request.imagePaths.some((p) => typeof p !== 'string'))
				) {
					return { ok: false, error: 'Invalid imagePaths' };
				}
				if (request.imagePaths && request.imagePaths.length > 0) {
					if (request.imagePaths.length > MAX_IMAGES_PER_MESSAGE) {
						return {
							ok: false,
							error: `Too many images — send at most ${MAX_IMAGES_PER_MESSAGE} at once`,
						};
					}

					for (const filePath of request.imagePaths) {
						if (!isSafeLocalImagePath(filePath)) {
							return {
								ok: false,
								error: `Invalid image path: ${filePath}`,
							};
						}
						const ext = imageExtension(filePath);
						if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
							return {
								ok: false,
								error: `Unsupported image format: ${filePath} — use ${[...SUPPORTED_IMAGE_EXTENSIONS].join(', ')}`,
							};
						}
					}

					const resolved = resolveCircleAndRecipient(
						appState.getState().circles,
						request.group,
						request.to,
						true,
					);
					if (!resolved.ok) {
						return resolved.response;
					}

					const sent = await appState.sendImages(
						resolved.circle.code,
						request.imagePaths,
						request.text ?? '',
						resolved.recipientId,
						'cli',
					);
					if (sent.ok) {
						if (sent.skipped?.length) {
							return {
								ok: true,
								warning: formatSkippedImages(sent.skipped),
								skipped: sent.skipped,
							};
						}
						return { ok: true };
					}
					return {
						ok: false,
						error: sent.error ?? 'Image send failed.',
						...(sent.skipped?.length
							? { warning: formatSkippedImages(sent.skipped), skipped: sent.skipped }
							: {}),
					};
				}
				const text = request.text ?? '';
				if (text.length === 0) {
					return { ok: false, error: 'Empty message' };
				}

				const resolved = resolveCircleAndRecipient(
					appState.getState().circles,
					request.group,
					request.to,
				);
				if (!resolved.ok) {
					return resolved.response;
				}

				const sent = await appState.sendChat(
					resolved.circle.code,
					text,
					resolved.recipientId,
					'cli',
				);
				return sent.ok
					? { ok: true }
					: { ok: false, error: sent.error ?? 'Send failed — no connection to the relay?' };
			}

			default:
				return { ok: false, error: `Unknown action "${request.action}"` };
		}
	};
}
