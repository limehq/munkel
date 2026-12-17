import {
	deriveGroupKeys,
	seal,
	open,
	openRaw,
	encodeChat,
	encodeProfile,
	encodePresence,
	encodeImage,
	decodePayload,
	assertPayloadFits,
	PayloadError,
	normalizeCircleCode,
	MAX_IMAGES_PER_MESSAGE,
	downloadBlob,
} from '../core';
import type { ImageItem } from '../core';
import { RelayClient } from './relay-client';
import { prepareImageAlbum } from './image-album-send';
import type { SendResult } from '../shared/send-result';
import { getCircleColor } from '../shared/group-color';
import { memberLabel } from '../shared/member-label';
import { normalizeSafeImageMime, type SafeImageMime } from '../shared/image-mime';
import { clampMessageText } from '@munkel/shared-wire/message-limits';
import { sanitizeForLog } from './logger';
import { BLOB_KEY_REGEX } from '@munkel/shared-wire/wire-constants';
import type { CircleState, IncomingImage, Member, NotchMessage, PresenceStatus, SendSource } from '../shared/types';
import type { ChatPayload, ClientMessage, PresencePayload, ProfilePayload, ServerMessage } from '../core';

export type { SendResult, SkippedImage } from '../shared/send-result';

export interface GroupSessionCallbacks {
	onStateChange(state: CircleState): void;
	onChat?(payload: { sender: string; text: string; isDirect: boolean; sentAt: string }): void;
	onNotch(message: NotchMessage): void;
	onError?(message: string): void;
	getColorIndex(): number;
	shouldShowOwnNotchMessages?(): boolean;
}

export const RECEIVED_IMAGES_LRU_CAP = 32;
const OWN_SENT_IMAGE_TTL_MS = 66_000;
const OWN_SENT_IMAGE_MAX_ENTRIES = 32;
const MAX_PROFILE_DISPLAY_NAME_CHARS = 64;
const MAX_PROFILE_AVATAR_CHARS = 256 * 1024;

function clampDisplayName(raw: string): string {
	const clamped = clampMessageText(raw);
	if (clamped.length <= MAX_PROFILE_DISPLAY_NAME_CHARS) return clamped;
	if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
		const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
		let result = '';
		let count = 0;
		for (const { segment } of segmenter.segment(clamped)) {
			if (count >= MAX_PROFILE_DISPLAY_NAME_CHARS) break;
			result += segment;
			count += 1;
		}
		return result;
	}
	let end = MAX_PROFILE_DISPLAY_NAME_CHARS;
	const code = clamped.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) end -= 1;
	return clamped.slice(0, end);
}

function sanitizeAvatar(raw: string | undefined): string | undefined {
	if (raw === undefined || raw.length === 0 || raw.length > MAX_PROFILE_AVATAR_CHARS) {
		return undefined;
	}
	return raw;
}

function sanitizeAvatarUrl(raw: string | undefined): string | undefined {
	if (raw === undefined) return undefined;
	try {
		const parsed = new URL(raw);
		const hostname = parsed.hostname.toLowerCase();
		if (
			parsed.protocol !== 'https:' ||
			(hostname !== 'avatars.githubusercontent.com' && !hostname.endsWith('.githubusercontent.com')) ||
			parsed.username ||
			parsed.password
		) {
			return undefined;
		}
		return parsed.toString();
	} catch {
		return undefined;
	}
}

export function buildEchoImages(items: ImageItem[]): IncomingImage[] {
	return items.map((it) => ({ id: it.r2Key, thumb: it.thumb, width: it.width, height: it.height }));
}

export class GroupSession {
	readonly code: string;
	readonly groupId: string;
	readonly relayClient: RelayClient;
	members: Member[] = [];
	isConnected = false;

	private readonly messageKey: CryptoKey;
	private identity: { displayName: string; avatar?: string; avatarURL?: string; presenceStatus: PresenceStatus; effectiveStatus?: PresenceStatus };
	private readonly callbacks: GroupSessionCallbacks;
	private readonly relayUrl: string;
	private readonly memberId: string;
	private frameQueue: ServerMessage[] = [];
	private frameProcessing = false;
	private readonly receivedImages = new Map<string, ImageItem>();
	private readonly ownSentImages = new Map<string, { bytes: Uint8Array; expiresAt: number }>();

	static async create(
		code: string,
		relayUrl: string,
		memberId: string,
		identity: { displayName: string; avatar?: string; avatarURL?: string; presenceStatus: PresenceStatus; effectiveStatus?: PresenceStatus },
		callbacks: GroupSessionCallbacks,
	): Promise<GroupSession> {
		const normalized = normalizeCircleCode(code);
		const { groupId, messageKey } = await deriveGroupKeys(normalized);
		return new GroupSession(normalized, groupId, relayUrl, memberId, messageKey, identity, callbacks);
	}

	private constructor(
		code: string,
		groupId: string,
		relayUrl: string,
		memberId: string,
		messageKey: CryptoKey,
		identity: { displayName: string; avatar?: string; avatarURL?: string; presenceStatus: PresenceStatus; effectiveStatus?: PresenceStatus },
		callbacks: GroupSessionCallbacks,
	) {
		this.code = code;
		this.groupId = groupId;
		this.relayUrl = relayUrl;
		this.memberId = memberId;
		this.messageKey = messageKey;
		this.identity = identity;
		this.callbacks = callbacks;
		this.relayClient = new RelayClient(relayUrl, groupId, memberId);
		this.attachListeners();
	}

	connect(): void {
		this.relayClient.connect();
	}

	disconnect(): void {
		this.relayClient.disconnect();
	}

	updateIdentity(identity: { displayName: string; avatar?: string; avatarURL?: string; presenceStatus: PresenceStatus; effectiveStatus?: PresenceStatus }): void {
		this.identity = identity;
	}

	async fetchFullImage(r2Key: string): Promise<Uint8Array> {
		if (!BLOB_KEY_REGEX.test(r2Key)) {
			throw new Error('Invalid r2Key');
		}
		const cached = this.getOwnSentImage(r2Key);
		if (cached) {
			return cached;
		}
		const result = await downloadBlob(this.relayUrl, this.groupId, r2Key);
		if (!result.ok || !result.body) {
			throw new Error(result.error ?? 'Download failed');
		}
		return openRaw(result.body, this.messageKey);
	}

	findImageMime(r2Key: string): SafeImageMime | undefined {
		if (this.getOwnSentImage(r2Key)) {
			return 'image/avif';
		}
		const item = this.receivedImages.get(r2Key);
		return item ? normalizeSafeImageMime(item.mime) : undefined;
	}

	private pruneExpiredOwnSentImages(now: number): void {
		for (const [key, entry] of this.ownSentImages) {
			if (entry.expiresAt <= now) {
				this.ownSentImages.delete(key);
			}
		}
	}

	private getOwnSentImage(r2Key: string, now = Date.now()): Uint8Array | undefined {
		const entry = this.ownSentImages.get(r2Key);
		if (!entry) return undefined;
		if (entry.expiresAt <= now) {
			this.ownSentImages.delete(r2Key);
			return undefined;
		}
		return entry.bytes;
	}

	private rememberOwnSentImage(r2Key: string, bytes: Uint8Array, now = Date.now()): void {
		this.pruneExpiredOwnSentImages(now);
		if (this.ownSentImages.has(r2Key)) {
			this.ownSentImages.delete(r2Key);
		}
		this.ownSentImages.set(r2Key, { bytes, expiresAt: now + OWN_SENT_IMAGE_TTL_MS });
		while (this.ownSentImages.size > OWN_SENT_IMAGE_MAX_ENTRIES) {
			const oldest = this.ownSentImages.keys().next().value;
			if (oldest === undefined) break;
			this.ownSentImages.delete(oldest);
		}
	}

	private rememberReceivedImage(r2Key: string, item: ImageItem): void {
		if (this.receivedImages.has(r2Key)) {
			this.receivedImages.delete(r2Key);
		}
		this.receivedImages.set(r2Key, {
			...item,
			mime: normalizeSafeImageMime(item.mime),
		});
		while (this.receivedImages.size > RECEIVED_IMAGES_LRU_CAP) {
			const oldest = this.receivedImages.keys().next().value;
			if (oldest === undefined) break;
			this.receivedImages.delete(oldest);
		}
	}

	async sendChat(text: string, to?: string, source: SendSource = 'gui'): Promise<SendResult> {
		const payload = encodeChat(text);
		const result = await this.sendPayload(payload, to);
		if (result.ok) {
			const silent = source !== 'gui' || !(this.callbacks.shouldShowOwnNotchMessages?.() ?? true);
			this.callbacks.onNotch(this.buildOwnNotchMessage(payload.text, payload.sentAt, silent, undefined, to));
		}
		return result;
	}

	async sendProfile(to?: string): Promise<SendResult> {
		return this.sendPayload(
			encodeProfile(this.identity.displayName, {
				avatarURL: sanitizeAvatarUrl(this.identity.avatarURL),
				status: this.identity.effectiveStatus ?? this.identity.presenceStatus,
			}),
			to,
		);
	}

	async broadcastPresence(status: PresenceStatus): Promise<SendResult> {
		return this.sendPayload(encodePresence(status));
	}

	async sendImages(
		imagePaths: string[],
		caption: string = '',
		to?: string,
		source: SendSource = 'gui',
	): Promise<SendResult> {
		if (imagePaths.length === 0) {
			return { ok: false, error: 'No images provided' };
		}
		if (imagePaths.length > MAX_IMAGES_PER_MESSAGE) {
			imagePaths = imagePaths.slice(0, MAX_IMAGES_PER_MESSAGE);
		}

		try {
			const { items, skipped, fullImages } = await prepareImageAlbum(
				imagePaths,
				this.messageKey,
				this.relayUrl,
				this.groupId,
			);

			if (items.length === 0) {
				return {
					ok: false,
					error: 'Could not send any images',
					skipped,
				};
			}

			const payload = encodeImage(items, caption);
			const result = await this.sendPayload(payload, to);
			if (!result.ok) {
				return skipped.length > 0 ? { ...result, skipped } : result;
			}

			for (const [r2Key, bytes] of fullImages) {
				this.rememberOwnSentImage(r2Key, bytes);
			}

			const silent = source !== 'gui' || !(this.callbacks.shouldShowOwnNotchMessages?.() ?? true);
			const images = buildEchoImages(items);
			const text = payload.caption || `Sent ${images.length} image${images.length === 1 ? '' : 's'}`;
			this.callbacks.onNotch(this.buildOwnNotchMessage(text, payload.sentAt, silent, images, to));

			return skipped.length > 0 ? { ok: true, skipped } : { ok: true };
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Could not send images';
			return { ok: false, error: message };
		}
	}

	private buildOwnNotchMessage(
		text: string,
		sentAt: string,
		silent: boolean,
		images?: IncomingImage[],
		to?: string,
	): NotchMessage {
		return {
			sender: this.identity.displayName || 'You',
			senderMemberId: this.memberId,
			text,
			isDirect: to !== undefined,
			isOwn: true,
			silent,
			...(to !== undefined ? { recipientMemberId: to } : {}),
			group: this.code,
			groupColor: getCircleColor(this.callbacks.getColorIndex()),
			receivedAt: new Date().toISOString(),
			sentAt,
			...(images ? { images } : {}),
		};
	}

	private async sendPayload(payload: ChatPayload | ProfilePayload | PresencePayload | { kind: 'image'; items: ImageItem[]; caption: string; sentAt: string }, to?: string): Promise<SendResult> {
		let sealed: string;
		try {
			const json = JSON.stringify(payload);
			sealed = await seal(json, this.messageKey);
			assertPayloadFits(sealed);
		} catch (err) {
			const message = err instanceof PayloadError ? err.message : 'Could not seal message';
			return { ok: false, error: message };
		}
		const wireOk = this.send({ type: 'send', payload: sealed, to });
		return wireOk
			? { ok: true }
			: { ok: false, error: 'Circle offline — message not sent.' };
	}

	toState(): CircleState {
		return {
			code: this.code,
			groupId: this.groupId,
			isConnected: this.isConnected,
			members: this.members,
			relayUrl: this.relayUrl,
		};
	}

	private send(message: ClientMessage): boolean {
		return this.relayClient.send(message);
	}

	private attachListeners(): void {
		this.relayClient.on('frame', (frame: ServerMessage) => {
			this.enqueueFrame(frame);
		});

		this.relayClient.on('disconnected', () => {
			this.isConnected = false;
			this.callbacks.onStateChange(this.toState());
		});

		this.relayClient.on('error', (err: Error) => {
			this.callbacks.onError?.(err.message);
		});
	}

	private enqueueFrame(frame: ServerMessage): void {
		this.frameQueue.push(frame);
		if (this.frameProcessing) return;
		this.frameProcessing = true;
		void this.processFrames();
	}

	private async processFrames(): Promise<void> {
		while (this.frameQueue.length > 0) {
			const frame = this.frameQueue.shift()!;
			try {
				await this.handleFrame(frame);
			} catch (err) {
				console.error('[group-session] frame handler failed:', err);
			}
		}
		this.frameProcessing = false;
	}

	private async handleFrame(frame: ServerMessage): Promise<void> {
		switch (frame.type) {
			case 'welcome': {
				this.isConnected = true;
				const known = new Map(this.members.map((m) => [m.memberId, m]));
				const seen = new Set<string>();
				this.members = frame.members
					.filter((memberId) => {
						if (seen.has(memberId)) return false;
						seen.add(memberId);
						return true;
					})
					.map((memberId) => {
						return (
							known.get(memberId) ?? {
								memberId,
								joinedAt: new Date().toISOString(),
							}
						);
					});
				this.callbacks.onStateChange(this.toState());
				void this.sendProfile();
				break;
			}

			case 'peer-joined': {
				if (!this.members.some((m) => m.memberId === frame.memberId)) {
					this.members.push({
						memberId: frame.memberId,
						joinedAt: new Date().toISOString(),
					});
				}
				this.callbacks.onStateChange(this.toState());
				void this.sendProfile(frame.memberId);
				break;
			}

			case 'peer-left': {
				this.members = this.members.filter((m) => m.memberId !== frame.memberId);
				this.callbacks.onStateChange(this.toState());
				break;
			}

			case 'message': {
				try {
					const plaintext = await open(frame.payload, this.messageKey);
					const decoded = decodePayload(plaintext);

					const senderRecord = this.members.find((m) => m.memberId === frame.from);
					const senderLabel = memberLabel(senderRecord ?? { memberId: frame.from });
					const isDirect = frame.to !== undefined;
					const colorIndex = this.callbacks.getColorIndex();

					if (decoded.kind === 'chat') {
						const text = clampMessageText(decoded.text);
						this.callbacks.onChat?.({
							sender: senderLabel,
							text,
							isDirect,
							sentAt: decoded.sentAt,
						});
						this.callbacks.onNotch({
							sender: senderLabel,
							senderMemberId: frame.from,
							text,
							isDirect,
							group: this.code,
							groupColor: getCircleColor(colorIndex),
							receivedAt: new Date().toISOString(),
							sentAt: decoded.sentAt,
						});
					} else if (decoded.kind === 'profile') {
						const displayName = clampDisplayName(decoded.displayName);
						const avatarURL = sanitizeAvatarUrl(decoded.avatarURL);
						const avatar = sanitizeAvatar(decoded.avatar);
						const index = this.members.findIndex((m) => m.memberId === frame.from);
						if (index >= 0) {
							this.members[index].displayName = displayName;
							if (avatarURL !== undefined) {
								this.members[index].avatarURL = avatarURL;
								delete this.members[index].avatar;
							} else if (avatar !== undefined) {
								this.members[index].avatar = avatar;
								delete this.members[index].avatarURL;
							} else {
								delete this.members[index].avatar;
								delete this.members[index].avatarURL;
							}
							if (decoded.status !== undefined) {
								this.members[index].status = decoded.status;
							}
						} else {
							const member: Member = {
								memberId: frame.from,
								displayName,
								joinedAt: new Date().toISOString(),
							};
							if (decoded.status !== undefined) {
								member.status = decoded.status;
							}

							if (avatarURL !== undefined) {
								member.avatarURL = avatarURL;
							} else if (avatar !== undefined) {
								member.avatar = avatar;
							}
							this.members.push(member);
						}
						this.callbacks.onStateChange(this.toState());
					} else if (decoded.kind === 'presence') {
						const index = this.members.findIndex((m) => m.memberId === frame.from);
						if (index >= 0) {
							this.members[index].status = decoded.status;
						} else {
							this.members.push({
								memberId: frame.from,
								status: decoded.status,
								joinedAt: new Date().toISOString(),
							});
						}
						this.callbacks.onStateChange(this.toState());
					} else if (decoded.kind === 'image') {
						for (const it of decoded.items) {
							this.rememberReceivedImage(it.r2Key, it);
						}
						const images: IncomingImage[] = decoded.items.map((it) => ({
							id: it.r2Key,
							thumb: it.thumb,
							width: it.width,
							height: it.height,
							mime: normalizeSafeImageMime(it.mime),
						}));
						const caption = clampMessageText(decoded.caption || '');
						this.callbacks.onNotch({
							sender: senderLabel,
							senderMemberId: frame.from,
							text: caption || `Sent ${images.length} image${images.length === 1 ? '' : 's'}`,
							isDirect,
							group: this.code,
							groupColor: getCircleColor(colorIndex),
							receivedAt: new Date().toISOString(),
							sentAt: decoded.sentAt,
							images,
						});
					}
				} catch (err) {
					console.error('[group-session] dropping undecryptable payload:', err);
				}
				break;
			}

			case 'pong': {
				break;
			}

			case 'error': {
				console.error('[group-session] relay error:', sanitizeForLog(frame.code), sanitizeForLog(frame.message));
				break;
			}

			default: {
				break;
			}
		}
	}
}
