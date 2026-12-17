import { describe, expect, it } from 'bun:test';
import type { BrowserWindow } from 'electron';
import { showNotchMessage, type NotchDispatchDeps } from '../notch-dispatch';
import type { NotchMessage } from '../../shared/types';

function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
	return {
		sender: 'Alice',
		text: 'hello',
		isDirect: false,
		group: 'blue-table-42',
		groupColor: '#3b82f6',
		receivedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

function createDispatchHarness() {
	const sentWebContents: Array<{ channel: string; payload: NotchMessage }> = [];
	const sentCustom: NotchMessage[] = [];
	const updated: NotchMessage[] = [];
	let shown = 0;
	let ensured = 0;
	let pendingReady: (() => void) | null = null;

	const win = {
		webContents: {
			send: (channel: string, payload: NotchMessage) => {
				sentWebContents.push({ channel, payload });
			},
		},
	} as unknown as BrowserWindow;

	const makeDeps = (opts: { deferReady?: boolean; useCustomSend?: boolean } = {}): NotchDispatchDeps => ({
		ensureNotchWindow: () => {
			ensured += 1;
			return win;
		},
		whenWindowReady: (_w, fn) => {
			if (opts.deferReady) {
				pendingReady = fn;
			} else {
				fn();
			}
		},
		updateNotch: (_w, data) => {
			updated.push(data);
		},
		showNotch: () => {
			shown += 1;
		},
		...(opts.useCustomSend
			? {
					sendNotchMessage: (_w, data) => {
						sentCustom.push(data);
					},
				}
			: {}),
	});

	return {
		win,
		sentWebContents,
		sentCustom,
		updated,
		getShown: () => shown,
		getEnsured: () => ensured,
		flushReady: () => {
			pendingReady?.();
			pendingReady = null;
		},
		makeDeps,
	};
}

describe('showNotchMessage', () => {
	it('dispatches silent pre-flagged messages only to history without updateNotch or showNotch', () => {
		const h = createDispatchHarness();
		const msg = makeMessage({ isOwn: true, silent: true, text: 'own silent' });

		showNotchMessage(msg, h.makeDeps({ useCustomSend: true }));

		expect(h.getEnsured()).toBe(1);
		expect(h.updated).toEqual([]);
		expect(h.getShown()).toBe(0);
		expect(h.sentCustom).toEqual([msg]);
	});

	it('routes visible messages with silent: false through updateNotch, showNotch, and notch-message', () => {
		const h = createDispatchHarness();
		const msg = makeMessage({ text: 'visible peer' });

		showNotchMessage(msg, h.makeDeps());

		expect(h.updated).toEqual([{ ...msg, silent: false }]);
		expect(h.getShown()).toBe(1);
		expect(h.sentWebContents).toEqual([
			{ channel: 'notch-message', payload: { ...msg, silent: false } },
		]);
	});

	it('propagates opts.silent = true (e.g. DND/away) to updateNotch, showNotch, and payload', () => {
		const h = createDispatchHarness();
		const msg = makeMessage({ text: 'dnd peek' });

		showNotchMessage(msg, h.makeDeps({ useCustomSend: true }), { silent: true });

		expect(h.updated).toEqual([{ ...msg, silent: true }]);
		expect(h.getShown()).toBe(1);
		expect(h.sentCustom).toEqual([{ ...msg, silent: true }]);
	});

	it('waits until whenWindowReady fires before updating, showing, or sending', () => {
		const h = createDispatchHarness();
		const msg = makeMessage({ text: 'deferred' });

		showNotchMessage(msg, h.makeDeps({ deferReady: true, useCustomSend: true }), { silent: false });

		expect(h.updated).toEqual([]);
		expect(h.getShown()).toBe(0);
		expect(h.sentCustom).toEqual([]);

		h.flushReady();

		expect(h.updated).toEqual([{ ...msg, silent: false }]);
		expect(h.getShown()).toBe(1);
		expect(h.sentCustom).toEqual([{ ...msg, silent: false }]);
	});
});
