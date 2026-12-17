import { describe, expect, it, afterEach, spyOn } from 'bun:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppState, validateRelayUrl } from '../session-store';
import type { IdentityStore, PersistedState } from '../identity-store';
import { decodePayload, deriveGroupKeys, normalizeCircleCode, open, seal, sealRaw } from '../../core';
import { generateWordCode } from '../../renderer/lib/word-codes';
import type { GroupSession } from '../group-session';
import { FakeTimers } from '../../test-support/fake-timers';

/**
 * Minimal in-memory stand-in for `IdentityStore`, so these tests exercise
 * `AppState`'s dev-echo-broadcasts logic (Plan 13 item 6) without touching
 * disk or a real relay connection — `joinCircle`/GroupSession wiring is
 * covered separately by group-session.test.ts's echo tests, which construct
 * a `GroupSession` directly with a `shouldEchoBroadcasts` stub.
 */
function stubIdentityStore(overrides?: Partial<PersistedState>): {
	store: IdentityStore;
	patches: Array<Partial<PersistedState>>;
} {
	const patches: Array<Partial<PersistedState>> = [];
	const state: PersistedState = {
		version: 4,
		memberId: 'stub-member',
		displayName: 'Stub User',
		presenceStatus: 'online',
		circles: [],
		localSalt: '00112233445566778899aabbccddeeff',
		launchAtLogin: false,
		autoUpdateCheck: true,
		paletteHotkey: 'Ctrl+Shift+M',
		allowInScreenshots: false,
		showOwnNotchMessages: true,
		preferredDisplayId: null,
		lastPaletteChannel: null,
		lastPaletteMember: null,
		...overrides,
	};
	return {
		patches,
		store: {
			load: () => state,
			save: () => {},
			patch: (fields: Partial<PersistedState>) => {
				patches.push(fields);
				Object.assign(state, fields);
			},
			addCircle: () => {},
			removeCircle: () => {},
		} as unknown as IdentityStore,
	};
}

function noop() {}

describe('AppState.preferredDisplayId', () => {
	it('defaults to null and reads/persists preferredDisplayId via identityStore.patch', () => {
		expect(new AppState(stubIdentityStore().store, noop, noop).getPreferredDisplayId()).toBeNull();
		const { store, patches } = stubIdentityStore({ preferredDisplayId: 42 });
		const appState = new AppState(store, noop, noop);
		expect(appState.getPreferredDisplayId()).toBe(42);

		appState.setPreferredDisplayId(108);
		expect(appState.getPreferredDisplayId()).toBe(108);
		appState.setPreferredDisplayId(null);
		expect(appState.getPreferredDisplayId()).toBeNull();
		expect(patches).toEqual([{ preferredDisplayId: 108 }, { preferredDisplayId: null }]);
	});
});

describe('AppState.showOwnNotchMessages', () => {
	it('defaults to true and reads persisted showOwnNotchMessages regardless of isDev', () => {
		expect(new AppState(stubIdentityStore().store, noop, noop).getShowOwnNotchMessages()).toBe(true);
		expect(
			new AppState(stubIdentityStore({ showOwnNotchMessages: false }).store, noop, noop, undefined, {
				isDev: false,
			}).getShowOwnNotchMessages(),
		).toBe(false);
		expect(
			new AppState(stubIdentityStore({ showOwnNotchMessages: false }).store, noop, noop, undefined, {
				isDev: true,
			}).getShowOwnNotchMessages(),
		).toBe(false);
	});

	it('persists via identityStore.patch and coerces non-boolean values', () => {
		const { store, patches } = stubIdentityStore({ showOwnNotchMessages: true });
		const appState = new AppState(store, noop, noop);

		appState.setShowOwnNotchMessages(false);
		expect(appState.getShowOwnNotchMessages()).toBe(false);
		expect(patches).toEqual([{ showOwnNotchMessages: false }]);

		appState.setShowOwnNotchMessages('yes' as unknown as boolean);
		expect(appState.getShowOwnNotchMessages()).toBe(true);
		expect(patches).toEqual([{ showOwnNotchMessages: false }, { showOwnNotchMessages: true }]);
	});
});

describe('AppState.fetchFullImage MIME sanitization', () => {
	const originalFetch = globalThis.fetch;
	let joinedCode: string | null = null;
	let appStateToClean: AppState | null = null;

	afterEach(async () => {
		globalThis.fetch = originalFetch;
		if (joinedCode && appStateToClean) {
			await appStateToClean.leaveCircle(joinedCode);
		}
		joinedCode = null;
		appStateToClean = null;
	});

	it('coerces peer image/svg+xml MIME to image/avif in fetchFullImage while keeping image/gif', async () => {
		const { store } = stubIdentityStore();
		const appState = new AppState(store, noop, noop);
		const code = 'mime-sanitize-circle';
		joinedCode = code;
		appStateToClean = appState;

		await appState.joinCircle(code, 'wss://relay.invalid/ws');
		const sessions = (appState as unknown as { sessions: Map<string, GroupSession> }).sessions;
		const session = sessions.get(code)!;

		const { messageKey } = await deriveGroupKeys(code);
		const svgKey = 'svg-key-00000001';
		const gifKey = 'gif-key-00000001';
		const imagePayload = {
			kind: 'image',
			items: [
				{ r2Key: svgKey, mime: 'image/svg+xml', width: 100, height: 100, byteLen: 12, thumb: 'AA' },
				{ r2Key: gifKey, mime: 'image/gif', width: 100, height: 100, byteLen: 12, thumb: 'BB' },
			],
			caption: '',
			sentAt: '2026-01-01T00:00:00.000Z',
		};
		const sealedFrame = await seal(JSON.stringify(imagePayload), messageKey);
		session.relayClient.emit('frame', { type: 'message', from: 'peer-1', payload: sealedFrame });
		await Promise.resolve();
		await Promise.resolve();

		const plaintext = new Uint8Array([10, 20, 30]);
		const sealedBlob = await sealRaw(plaintext, messageKey);
		globalThis.fetch = (async () => new Response(sealedBlob, { status: 200 })) as typeof fetch;

		const svgResult = await appState.fetchFullImage(code, svgKey);
		expect(svgResult).toEqual({ ok: true, data: plaintext, mime: 'image/avif' });

		const gifResult = await appState.fetchFullImage(code, gifKey);
		expect(gifResult).toEqual({ ok: true, data: plaintext, mime: 'image/gif' });
	});

	it('joins a generated 4-word+NN Windows channel code through AppState.joinCircle', async () => {
		const { store } = stubIdentityStore();
		const appState = new AppState(store, noop, noop);
		const code = generateWordCode();
		joinedCode = code;
		appStateToClean = appState;

		await appState.joinCircle(code, 'wss://relay.invalid/ws');
		const state = appState.getState();
		expect(state.circles).toHaveLength(1);
		expect(state.circles[0]!.code).toBe(code);
		expect(state.circles[0]!.groupId).toMatch(/^[0-9a-f]{32}$/);
	});
});

describe('validateRelayUrl', () => {
	it('allows wss:// in both packaged and dev builds', () => {
		expect(validateRelayUrl('wss://relay.munkel.app/ws', false)).toBe('wss://relay.munkel.app/ws');
		expect(validateRelayUrl('wss://relay.munkel.app/ws', true)).toBe('wss://relay.munkel.app/ws');
	});

	it('allows ws:// only on loopback hosts when isDev is true', () => {
		expect(validateRelayUrl('ws://127.0.0.1:8787', true)).toBe('ws://127.0.0.1:8787');
		expect(validateRelayUrl('ws://localhost:8787/ws', true)).toBe('ws://localhost:8787/ws');
		expect(validateRelayUrl('ws://[::1]:8787/ws', true)).toBe('ws://[::1]:8787/ws');
		expect(() => validateRelayUrl('ws://127.0.0.1:8787', false)).toThrow(/wss:\/\//);
		expect(() => validateRelayUrl('ws://relay.example.com/ws', true)).toThrow(/wss:\/\//);
	});

	it('rejects credentials, query strings, hashes, http/https, and invalid URLs', () => {
		expect(() => validateRelayUrl('wss://user:pass@relay.munkel.app', false)).toThrow(/credentials/);
		expect(() => validateRelayUrl('wss://relay.munkel.app/?a=1', false)).toThrow(/query or hash/);
		expect(() => validateRelayUrl('wss://relay.munkel.app/#x', false)).toThrow(/query or hash/);
		expect(() => validateRelayUrl('https://relay.munkel.app', false)).toThrow(/wss:\/\//);
		expect(() => validateRelayUrl('http://127.0.0.1:8787', true)).toThrow(/wss:\/\//);
		expect(() => validateRelayUrl('not-a-url', true)).toThrow(/Invalid relay URL/);
	});
});

describe('AppState.restoreCircles localhost repair', () => {
	let appState: AppState | null = null;

	afterEach(async () => {
		if (appState) {
			for (const circle of appState.getState().circles) {
				await appState.leaveCircle(circle.code);
			}
		}
		appState = null;
	});

	it('repairs persisted localhost relay URLs to DEFAULT_RELAY_URL before validation in packaged mode', async () => {
		const createdUrls: string[] = [];
		const { store } = stubIdentityStore({
			circles: [
				{ code: 'repair-before-validate', relayUrl: 'ws://127.0.0.1:8787/ws', joinedAt: '2026-01-01T00:00:00.000Z' },
			],
		});
		appState = new AppState(store, noop, noop, undefined, {
			isDev: false,
			createSession: async (code, relayUrl) => {
				createdUrls.push(relayUrl);
				return {
					code: normalizeCircleCode(code),
					connect: noop,
					disconnect: noop,
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: false,
						members: [],
						relayUrl,
					}),
				} as unknown as GroupSession;
			},
		});

		await appState.restoreCircles();

		expect(createdUrls).toHaveLength(1);
		expect(createdUrls[0].startsWith('wss://')).toBe(true);
	});

	it('does not rewrite non-loopback hostnames containing localhost such as wss://localhost.example.com', async () => {
		const createdUrls: string[] = [];
		const { store } = stubIdentityStore({
			circles: [
				{ code: 'non-loopback-host', relayUrl: 'wss://localhost.example.com/ws', joinedAt: '2026-01-01T00:00:00.000Z' },
			],
		});
		appState = new AppState(store, noop, noop, undefined, {
			isDev: false,
			createSession: async (code, relayUrl) => {
				createdUrls.push(relayUrl);
				return {
					code: normalizeCircleCode(code),
					connect: noop,
					disconnect: noop,
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: false,
						members: [],
						relayUrl,
					}),
				} as unknown as GroupSession;
			},
		});

		await appState.restoreCircles();

		expect(createdUrls).toEqual(['wss://localhost.example.com/ws']);
	});
});

describe('AppState M2 hardening (setRelayUrl rollback, updateIdentity rollback, dispose)', () => {
	let appState: AppState | null = null;
	let timers: FakeTimers | null = null;
	let setTimeoutSpy: ReturnType<typeof spyOn> | null = null;

	afterEach(() => {
		setTimeoutSpy?.mockRestore();
		setTimeoutSpy = null;
		timers?.restore();
		timers = null;
		appState?.dispose();
		appState = null;
	});

	it('setRelayUrl creates new session inside withCircleLock without deadlock and rolls back on addCircle failure', async () => {
		const events: string[] = [];
		const { store } = stubIdentityStore();
		let failAdd = false;
		let sessionIndex = 0;
		(store as unknown as { addCircle: (code: string, url: string) => void }).addCircle = (code, url) => {
			if (failAdd) throw new Error('disk write failed');
			events.push(`addCircle:${code}:${url}`);
		};

		appState = new AppState(store, noop, noop, undefined, {
			createSession: async (code, relayUrl) => {
				const id = ++sessionIndex;
				return {
					code: normalizeCircleCode(code),
					connect: () => events.push(`connect:${id}:${relayUrl}`),
					disconnect: () => events.push(`disconnect:${id}`),
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: false,
						members: [],
						relayUrl,
					}),
				} as unknown as GroupSession;
			},
		});

		await appState.setRelayUrl('rollback-circle', 'wss://relay.one/ws');
		expect(appState.getState().circles[0]?.relayUrl).toBe('wss://relay.one/ws');

		failAdd = true;
		await expect(appState.setRelayUrl('rollback-circle', 'wss://relay.two/ws')).rejects.toThrow('disk write failed');
		expect(appState.getState().circles[0]?.relayUrl).toBe('wss://relay.one/ws');
		expect(events).toContain('disconnect:2');
		expect(events).not.toContain('disconnect:1');
	});

	it('updateIdentity persists before mutating in-memory identity and skips scheduling after dispose', () => {
		const { store } = stubIdentityStore();
		let failPatch = true;
		const originalPatch = store.patch.bind(store);
		(store as unknown as { patch: (fields: Partial<PersistedState>) => void }).patch = (fields) => {
			if (failPatch) throw new Error('patch failed');
			originalPatch(fields);
		};

		let profileBroadcasts = 0;
		appState = new AppState(store, noop, noop, undefined, {
			createSession: async (code, relayUrl) =>
				({
					code: normalizeCircleCode(code),
					connect: noop,
					disconnect: noop,
					updateIdentity: noop,
					sendProfile: async () => {
						profileBroadcasts += 1;
						return { ok: true };
					},
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: true,
						members: [],
						relayUrl,
					}),
				}) as unknown as GroupSession,
		});

		expect(() => appState!.updateIdentity({ displayName: 'New Name' })).toThrow('patch failed');
		expect(appState.getIdentity().displayName).toBe('Stub User');

		timers = new FakeTimers();
		timers.install();
		setTimeoutSpy = spyOn(globalThis, 'setTimeout');

		failPatch = false;
		appState.updateIdentity({ displayName: 'Before Dispose' });
		expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

		appState.dispose();
		setTimeoutSpy.mockClear();

		appState.updateIdentity({ displayName: 'After Dispose' });
		expect(setTimeoutSpy).not.toHaveBeenCalled();
		timers.advance(5000);
		expect(profileBroadcasts).toBe(0);
	});

	it('joinCircle rolls back session and leaves circles empty when addCircle throws, allowing retry', async () => {
		const events: string[] = [];
		const { store } = stubIdentityStore();
		let failAdd = true;
		let sessionIndex = 0;
		(store as unknown as { addCircle: (code: string, url: string) => void }).addCircle = (code, url) => {
			if (failAdd) throw new Error('persist addCircle failed');
			events.push(`addCircle:${code}:${url}`);
		};

		appState = new AppState(store, noop, noop, undefined, {
			createSession: async (code, relayUrl) => {
				const id = ++sessionIndex;
				return {
					code: normalizeCircleCode(code),
					connect: () => events.push(`connect:${id}`),
					disconnect: () => events.push(`disconnect:${id}`),
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: false,
						members: [],
						relayUrl,
					}),
				} as unknown as GroupSession;
			},
		});

		await expect(appState.joinCircle('ghost-check', 'wss://relay.one/ws')).rejects.toThrow('persist addCircle failed');
		expect(events).toContain('disconnect:1');
		expect(events).not.toContain('connect:1');
		expect(appState.getState().circles).toEqual([]);

		failAdd = false;
		await appState.joinCircle('ghost-check', 'wss://relay.one/ws');
		expect(appState.getState().circles).toHaveLength(1);
		expect(events).toContain('addCircle:ghost-check:wss://relay.one/ws');
		expect(events).toContain('connect:2');
	});

	it('dispose disconnects all sessions and clears state', async () => {
		const disconnected: string[] = [];
		const { store } = stubIdentityStore();
		appState = new AppState(store, noop, noop, undefined, {
			createSession: async (code, relayUrl) =>
				({
					code: normalizeCircleCode(code),
					connect: noop,
					disconnect: () => disconnected.push(normalizeCircleCode(code)),
					toState: () => ({
						code: normalizeCircleCode(code),
						groupId: 'g-1',
						isConnected: true,
						members: [],
						relayUrl,
					}),
				}) as unknown as GroupSession,
		});

		await appState.joinCircle('dispose-one', 'wss://relay.invalid/ws');
		await appState.joinCircle('dispose-two', 'wss://relay.invalid/ws');
		expect(appState.getState().circles).toHaveLength(2);

		appState.dispose();
		expect(disconnected).toEqual(['dispose-one', 'dispose-two']);
		expect(appState.getState().circles).toEqual([]);
	});

	it('propagates setPresenceStatus("dnd") and setLocalPresenceStatus("away") to open sessions on welcome and peer-joined (B2)', async () => {
		const wss = new WebSocketServer({ port: 0 });
		try {
			const addr = wss.address();
			if (!addr || typeof addr === 'string') throw new Error('expected numeric port');
			const relayUrl = `ws://127.0.0.1:${addr.port}`;
			const code = 'presence-b2-test-11';
			const { messageKey } = await deriveGroupKeys(code);

			const sentFrames: Array<{ type: string; payload?: string; to?: string }> = [];
			let resolveFrameWaiter: (() => void) | null = null;
			const waitForFrameCount = (count: number) =>
				sentFrames.length >= count
					? Promise.resolve()
					: new Promise<void>((resolve) => {
							const check = () => {
								if (sentFrames.length >= count) resolve();
								else resolveFrameWaiter = check;
							};
							resolveFrameWaiter = check;
						});

			const socketReady = new Promise<WebSocket>((resolve) => {
				wss.once('connection', (ws) => {
					ws.on('message', (raw) => {
						const parsed = JSON.parse(raw.toString()) as { type: string; payload?: string; to?: string };
						if (parsed.type === 'send') {
							sentFrames.push(parsed);
							resolveFrameWaiter?.();
						}
					});
					resolve(ws);
				});
			});

			const { store } = stubIdentityStore({ presenceStatus: 'online' });
			appState = new AppState(store, noop, noop, undefined, { isDev: true });
			await appState.joinCircle(code, relayUrl);
			const ws = await socketReady;

			ws.send(JSON.stringify({ type: 'welcome', members: [] }));
			await waitForFrameCount(1);
			const initialProfile = decodePayload(await open(sentFrames[0]!.payload!, messageKey));
			expect(initialProfile).toMatchObject({ kind: 'profile', status: 'online' });

			// Switch manual presence to dnd; reconnect welcome and peer-joined must send dnd
			appState.setPresenceStatus('dnd');
			ws.send(JSON.stringify({ type: 'welcome', members: [] }));
			await waitForFrameCount(2);
			const afterWelcome = decodePayload(await open(sentFrames[1]!.payload!, messageKey));
			expect(afterWelcome).toMatchObject({ kind: 'profile', status: 'dnd' });

			ws.send(JSON.stringify({ type: 'peer-joined', memberId: 'peer-2' }));
			await waitForFrameCount(3);
			const afterPeerJoined = decodePayload(await open(sentFrames[2]!.payload!, messageKey));
			expect(afterPeerJoined).toMatchObject({ kind: 'profile', status: 'dnd' });

			// Switch back to online, then trigger auto-away via setLocalPresenceStatus('away')
			appState.setPresenceStatus('online');
			appState.setLocalPresenceStatus('away');
			ws.send(JSON.stringify({ type: 'welcome', members: [] }));
			await waitForFrameCount(4);
			const autoAwayProfile = decodePayload(await open(sentFrames[3]!.payload!, messageKey));
			expect(autoAwayProfile).toMatchObject({ kind: 'profile', status: 'away' });
		} finally {
			appState?.dispose();
			appState = null;
			wss.close();
		}
	});
});
