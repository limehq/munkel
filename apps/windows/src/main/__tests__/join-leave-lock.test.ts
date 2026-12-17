import { afterEach, describe, expect, it } from 'bun:test';
import { normalizeCircleCode } from '../../core';
import { AppState } from '../session-store';
import type { GroupSession } from '../group-session';
import type { IdentityStore, PersistedState } from '../identity-store';

const CODE = 'join-leave-lock-race';
const RELAY_URL = 'wss://relay.invalid/ws';

function defer<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function trackingIdentityStore(overrides?: Partial<PersistedState>): {
	store: IdentityStore;
	state: PersistedState;
	added: string[];
	removed: string[];
} {
	const added: string[] = [];
	const removed: string[] = [];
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
		added,
		removed,
		state,
		store: {
			load: () => state,
			save: () => {},
			patch: (fields: Partial<PersistedState>) => {
				Object.assign(state, fields);
			},
			addCircle: (code: string, relayUrl: string) => {
				added.push(code);
				const normalized = normalizeCircleCode(code);
				if (!state.circles.some((c) => c.code === normalized)) {
					state.circles.push({
						code: normalized,
						relayUrl,
						joinedAt: new Date().toISOString(),
					});
				}
			},
			removeCircle: (code: string) => {
				removed.push(code);
				const normalized = normalizeCircleCode(code);
				state.circles = state.circles.filter((c) => c.code !== normalized);
			},
		} as unknown as IdentityStore,
	};
}

function stubSession(code: string): GroupSession {
	return {
		code: normalizeCircleCode(code),
		connect: () => {},
		disconnect: () => {},
		toState: () => ({
			code: normalizeCircleCode(code),
			members: [],
			isConnected: false,
			colorIndex: 0,
		}),
	} as unknown as GroupSession;
}

describe('AppState join/leave lock (#86)', () => {
	let appState: AppState | null = null;

	afterEach(async () => {
		if (appState) {
			for (const circle of appState.getState().circles) {
				await appState.leaveCircle(circle.code);
			}
		}
		appState = null;
	});

	it('leave during in-flight create does not resurrect session or persistence', async () => {
		const createGate = defer<void>();
		const { store, state, added, removed } = trackingIdentityStore();
		let createStarted = false;

		appState = new AppState(store, () => {}, () => {}, undefined, {
			createSession: async (code) => {
				createStarted = true;
				await createGate.promise;
				return stubSession(code);
			},
		});

		const normalized = normalizeCircleCode(CODE);
		const joinDone = appState.joinCircle(CODE, RELAY_URL);
		await Promise.resolve();
		expect(createStarted).toBe(true);

		const leaveDone = appState.leaveCircle(CODE);
		createGate.resolve(undefined);

		await joinDone;
		await leaveDone;

		expect(appState.getState().circles).toEqual([]);
		expect(state.circles).toEqual([]);
		expect(added).toEqual([normalized]);
		expect(removed).toEqual([normalized]);
	});

	it('setRelayUrl then leave while rejoin create is in flight stays left', async () => {
		const createGate = defer<void>();
		const { store, state } = trackingIdentityStore();
		let createCount = 0;

		appState = new AppState(store, () => {}, () => {}, undefined, {
			createSession: async (code) => {
				createCount += 1;
				if (createCount === 1) {
					return stubSession(code);
				}
				await createGate.promise;
				return stubSession(code);
			},
		});

		await appState.joinCircle(CODE, RELAY_URL);
		expect(appState.getState().circles).toHaveLength(1);

		const relayDone = appState.setRelayUrl(CODE, 'wss://relay.other/ws');
		await Promise.resolve();
		expect(createCount).toBe(2);

		const leaveDone = appState.leaveCircle(CODE);
		createGate.resolve(undefined);

		await relayDone;
		await leaveDone;

		expect(appState.getState().circles).toEqual([]);
		expect(state.circles).toEqual([]);
	});

	it('serializes multi-waiter join -> leave -> join through withCircleLock in FIFO order', async () => {
		const firstGate = defer<void>();
		const secondGate = defer<void>();
		const order: string[] = [];
		const { store, state } = trackingIdentityStore();
		let creates = 0;

		appState = new AppState(store, () => {}, () => {}, undefined, {
			createSession: async (code) => {
				creates += 1;
				const idx = creates;
				order.push(`create-start-${idx}`);
				if (idx === 1) await firstGate.promise;
				if (idx === 2) await secondGate.promise;
				order.push(`create-done-${idx}`);
				return stubSession(code);
			},
		});

		const p1 = appState.joinCircle(CODE, RELAY_URL).then(() => order.push('join1-done'));
		const p2 = appState.leaveCircle(CODE).then(() => order.push('leave-done'));
		const p3 = appState.joinCircle(CODE, RELAY_URL).then(() => order.push('join2-done'));

		await Promise.resolve();
		expect(creates).toBe(1);

		firstGate.resolve(undefined);
		await p1;
		await p2;
		secondGate.resolve(undefined);
		await p3;

		expect(order).toEqual([
			'create-start-1',
			'create-done-1',
			'join1-done',
			'leave-done',
			'create-start-2',
			'create-done-2',
			'join2-done',
		]);
		expect(appState.getState().circles).toHaveLength(1);
		expect(state.circles).toHaveLength(1);
	});
});
