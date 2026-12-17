import { normalizeCircleCode } from '../core';
import { IdentityStore } from './identity-store';
import { GroupSession, type GroupSessionCallbacks, type SendResult } from './group-session';
import type { IdentityState, NotchMessage, PresenceStatus, SendSource, StateUpdate } from '../shared/types';
import { normalizeSafeImageMime, type SafeImageMime } from '../shared/image-mime';

const DEFAULT_RELAY_URL = process.env.MUNKEL_RELAY_URL ?? 'wss://relay.munkel.app';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function validateRelayUrl(rawUrl: string, isDev: boolean): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error('Invalid relay URL');
	}
	if (parsed.username || parsed.password) {
		throw new Error('Relay URL must not include credentials');
	}
	if (parsed.search !== '' || parsed.hash !== '') {
		throw new Error('Relay URL must not include query or hash');
	}
	if (parsed.protocol === 'wss:') {
		return rawUrl;
	}
	if (parsed.protocol === 'ws:' && isDev && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
		return rawUrl;
	}
	throw new Error(
		isDev
			? 'Relay URL must use wss:// (or ws:// on localhost/127.0.0.1/[::1] in dev)'
			: 'Relay URL must use wss://',
	);
}

function isLoopbackRelayUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
	} catch {
		return false;
	}
}

function maskCircleCode(code: string): string {
	return `${code.slice(0, 4)}…`;
}

export type { StateUpdate, CircleState } from '../shared/types';

interface IdentityUpdate {
	displayName: string;
	avatar?: string;
	avatarURL?: string;
	githubLogin?: string;
}

type SessionFactory = typeof GroupSession.create;

export class AppState {
	private readonly sessions = new Map<string, GroupSession>();
	private readonly circleLocks = new Map<string, Promise<void>>();
	private readonly createSession: SessionFactory;
	private identity: IdentityState;
	private profileTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly isDev: boolean;
	private showOwnNotchMessages: boolean;
	private preferredDisplayId: number | null;
	private disposed = false;

	constructor(
		private readonly identityStore: IdentityStore,
		private readonly onBroadcast: (update: StateUpdate) => void,
		private readonly onNotch: (message: NotchMessage) => void,
		private readonly onRelayError?: (message: string) => void,
		options?: { isDev?: boolean; createSession?: SessionFactory },
	) {
		this.createSession = options?.createSession ?? GroupSession.create;
		const persisted = identityStore.load();
		const presenceStatus = persisted.presenceStatus ?? 'online';
		this.identity = {
			memberId: persisted.memberId,
			displayName: persisted.displayName,
			avatar: persisted.avatar,
			avatarURL: persisted.avatarURL,
			githubLogin: persisted.githubLogin,
			presenceStatus,
			effectiveStatus: presenceStatus,
		};
		this.isDev = !!options?.isDev;
		this.showOwnNotchMessages = persisted.showOwnNotchMessages ?? true;
		this.preferredDisplayId = persisted.preferredDisplayId ?? null;
	}

	get localPresenceStatus(): PresenceStatus {
		return this.identity.presenceStatus;
	}

	getShowOwnNotchMessages(): boolean {
		return this.showOwnNotchMessages;
	}

	setShowOwnNotchMessages(enabled: boolean): void {
		const value = !!enabled;
		this.identityStore.patch({ showOwnNotchMessages: value });
		this.showOwnNotchMessages = value;
	}

	getPreferredDisplayId(): number | null {
		return this.preferredDisplayId;
	}

	setPreferredDisplayId(displayId: number | null): void {
		const normalized = typeof displayId === 'number' && Number.isFinite(displayId) ? displayId : null;
		this.identityStore.patch({ preferredDisplayId: normalized });
		this.preferredDisplayId = normalized;
	}

	private async withCircleLock<T>(normalized: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.circleLocks.get(normalized);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = prev ? prev.then(() => gate, () => gate) : gate;
		this.circleLocks.set(normalized, tail);
		if (prev) {
			await prev.catch(() => {});
		}
		try {
			return await fn();
		} finally {
			if (this.circleLocks.get(normalized) === tail) {
				this.circleLocks.delete(normalized);
			}
			release();
		}
	}

	private createSessionCallbacks(normalized: string): GroupSessionCallbacks {
		return {
			onStateChange: () => this.broadcast(),
			onNotch: (message) => this.onNotch(message),
			onError: (message) => this.onRelayError?.(message),
			getColorIndex: () => this.getState().circles.findIndex((c) => c.code === normalized),
			shouldShowOwnNotchMessages: () => this.showOwnNotchMessages,
		};
	}

	private async joinCircleLocked(normalized: string, relayUrl?: string): Promise<void> {
		if (this.disposed || this.sessions.has(normalized)) {
			return;
		}
		const persisted = this.identityStore.load().circles.find((c) => c.code === normalized);
		const url = validateRelayUrl(relayUrl ?? persisted?.relayUrl ?? DEFAULT_RELAY_URL, this.isDev);
		console.error(
			'[session] joinCircle',
			JSON.stringify({
				code: maskCircleCode(normalized),
				relayUrl: url,
				memberId: `${this.identity.memberId.slice(0, 8)}…`,
			}),
		);

		const session = await this.createSession(
			normalized,
			url,
			this.identity.memberId,
			this.identity,
			this.createSessionCallbacks(normalized),
		);
		if (this.disposed) {
			session.disconnect();
			return;
		}
		try {
			this.identityStore.addCircle(normalized, url);
		} catch (err) {
			session.disconnect();
			throw err;
		}
		this.sessions.set(normalized, session);
		session.connect();
		this.broadcast();
	}

	async joinCircle(code: string, relayUrl?: string): Promise<void> {
		const normalized = normalizeCircleCode(code);
		return this.withCircleLock(normalized, () => this.joinCircleLocked(normalized, relayUrl));
	}

	async leaveCircle(code: string): Promise<void> {
		const normalized = normalizeCircleCode(code);
		await this.withCircleLock(normalized, async () => {
			const session = this.sessions.get(normalized);
			if (session) {
				session.disconnect();
				this.sessions.delete(normalized);
			}
			this.identityStore.removeCircle(normalized);
			this.broadcast();
		});
	}

	async sendChat(code: string, text: string, to?: string, source: SendSource = 'gui'): Promise<SendResult> {
		const normalized = normalizeCircleCode(code);
		const session = this.sessions.get(normalized);
		if (!session) {
			return { ok: false, error: 'Circle offline — message not sent.' };
		}
		return session.sendChat(text, to, source);
	}

	async sendImages(
		code: string,
		paths: string[],
		caption: string,
		to?: string,
		source: SendSource = 'gui',
	): Promise<SendResult> {
		const normalized = normalizeCircleCode(code);
		const session = this.sessions.get(normalized);
		if (!session) {
			return { ok: false, error: 'Circle offline — message not sent.' };
		}
		return session.sendImages(paths, caption, to, source);
	}

	async fetchFullImage(
		code: string,
		r2Key: string,
	): Promise<{ ok: true; data: Uint8Array; mime: SafeImageMime } | { ok: false; error: string }> {
		const normalized = normalizeCircleCode(code);
		const session = this.sessions.get(normalized);
		if (!session) {
			return { ok: false, error: 'Circle offline' };
		}
		const mime = normalizeSafeImageMime(session.findImageMime(r2Key));
		try {
			const data = await session.fetchFullImage(r2Key);
			return { ok: true, data, mime };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	updateIdentity(next: IdentityUpdate): void {
		this.identityStore.patch(next);
		this.identity = { ...this.identity, ...next };
		for (const session of this.sessions.values()) {
			session.updateIdentity(this.identity);
		}
		this.broadcast();
		if (this.disposed) return;
		if (this.profileTimer) clearTimeout(this.profileTimer);
		this.profileTimer = setTimeout(() => {
			this.profileTimer = null;
			void this.broadcastProfiles();
		}, 1000);
	}

	setPresenceStatus(status: PresenceStatus): void {
		if (this.identity.presenceStatus === status && this.identity.effectiveStatus === status) return;
		this.identityStore.patch({ presenceStatus: status });
		this.identity = { ...this.identity, presenceStatus: status, effectiveStatus: status };
		for (const session of this.sessions.values()) {
			session.updateIdentity(this.identity);
		}
		this.broadcast();
	}

	setLocalPresenceStatus(status: PresenceStatus): void {
		if (this.identity.effectiveStatus === status) return;
		this.identity = { ...this.identity, effectiveStatus: status };
		for (const session of this.sessions.values()) {
			session.updateIdentity(this.identity);
		}
		this.broadcast();
	}

	broadcastPresenceStatus(status: PresenceStatus): void {
		for (const session of this.sessions.values()) {
			void session.broadcastPresence(status);
		}
	}

	getIdentity(): IdentityState {
		return this.identity;
	}

	flushProfileBroadcast(): void {
		if (this.profileTimer) {
			clearTimeout(this.profileTimer);
			this.profileTimer = null;
		}
		if (this.disposed) return;
		void this.broadcastProfiles();
	}

	async setRelayUrl(code: string, relayUrl: string): Promise<void> {
		const normalized = normalizeCircleCode(code);
		const validatedUrl = validateRelayUrl(relayUrl, this.isDev);
		await this.withCircleLock(normalized, async () => {
			if (this.disposed) return;
			const oldSession = this.sessions.get(normalized);
			if (!oldSession) {
				await this.joinCircleLocked(normalized, validatedUrl);
				return;
			}
			const newSession = await this.createSession(
				normalized,
				validatedUrl,
				this.identity.memberId,
				this.identity,
				this.createSessionCallbacks(normalized),
			);
			if (this.disposed) {
				newSession.disconnect();
				return;
			}
			newSession.connect();
			try {
				this.identityStore.addCircle(normalized, validatedUrl);
			} catch (err) {
				newSession.disconnect();
				throw err;
			}
			this.sessions.set(normalized, newSession);
			oldSession.disconnect();
			this.broadcast();
		});
	}

	getState(): StateUpdate {
		return {
			identity: this.identity,
			circles: Array.from(this.sessions.values()).map((session) => session.toState()),
		};
	}

	async restoreCircles(): Promise<void> {
		const circles = this.identityStore.load().circles;
		console.error(
			'[session] restoreCircles',
			JSON.stringify({
				count: circles.length,
				circles: circles.map((c) => ({ code: maskCircleCode(c.code), relayUrl: c.relayUrl })),
			}),
		);
		for (const circle of circles) {
			const relayUrl = isLoopbackRelayUrl(circle.relayUrl)
				? DEFAULT_RELAY_URL
				: circle.relayUrl;
			if (relayUrl !== circle.relayUrl) {
				console.error(
					'[session] repair localhost relayUrl → default',
					JSON.stringify({ code: maskCircleCode(circle.code), from: circle.relayUrl, to: relayUrl }),
				);
			}
			try {
				validateRelayUrl(relayUrl, this.isDev);
				await this.joinCircle(circle.code, relayUrl);
			} catch (err) {
				console.error(
					'[session] restoreCircle failed',
					JSON.stringify({
						code: maskCircleCode(circle.code),
						error: err instanceof Error ? err.message : String(err),
					}),
				);
			}
		}
	}

	broadcast(): void {
		this.onBroadcast(this.getState());
	}

	dispose(): void {
		this.disposed = true;
		if (this.profileTimer) {
			clearTimeout(this.profileTimer);
			this.profileTimer = null;
		}
		for (const session of this.sessions.values()) {
			session.disconnect();
		}
		this.sessions.clear();
	}

	private broadcastProfiles(): void {
		for (const session of this.sessions.values()) {
			void session.sendProfile();
		}
	}
}
