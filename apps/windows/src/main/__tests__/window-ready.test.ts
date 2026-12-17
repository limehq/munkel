import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { BrowserWindow } from 'electron';
import { whenWindowReady } from '../window-ready';

function fakeWindow(options?: { loading?: boolean; destroyed?: boolean }) {
	const webContents = new EventEmitter() as EventEmitter & { isLoading: () => boolean };
	let loading = options?.loading ?? true;
	let destroyed = options?.destroyed ?? false;
	let destroyCalls = 0;

	webContents.isLoading = () => loading;

	const win = {
		isDestroyed: () => destroyed,
		destroy: () => {
			destroyCalls += 1;
			destroyed = true;
			webContents.emit('destroyed');
		},
		webContents,
	};

	return {
		win: win as unknown as BrowserWindow,
		webContents,
		setLoading: (value: boolean) => {
			loading = value;
		},
		setDestroyed: (value: boolean) => {
			destroyed = value;
		},
		getDestroyCalls: () => destroyCalls,
	};
}

describe('whenWindowReady', () => {
	let errorSpy: ReturnType<typeof spyOn> | null = null;

	afterEach(() => {
		errorSpy?.mockRestore();
		errorSpy = null;
	});

	it('runs immediately when window is not loading', () => {
		const fake = fakeWindow({ loading: false });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});

		expect(ran).toBe(1);
	});

	it('does nothing when window is already destroyed', () => {
		const fake = fakeWindow({ loading: false, destroyed: true });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});

		expect(ran).toBe(0);
	});

	it('waits for did-finish-load and cleans up listeners', () => {
		const fake = fakeWindow({ loading: true });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});
		expect(ran).toBe(0);
		expect(fake.webContents.listenerCount('did-finish-load')).toBe(1);
		expect(fake.webContents.listenerCount('did-fail-load')).toBe(1);
		expect(fake.webContents.listenerCount('destroyed')).toBe(1);

		fake.webContents.emit('did-finish-load');

		expect(ran).toBe(1);
		expect(fake.webContents.listenerCount('did-finish-load')).toBe(0);
		expect(fake.webContents.listenerCount('did-fail-load')).toBe(0);
		expect(fake.webContents.listenerCount('destroyed')).toBe(0);
	});

	it('ignores ERR_ABORTED (-3) and subframe failures without destroying the window', () => {
		const fake = fakeWindow({ loading: true });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});

		fake.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://app', true);
		fake.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://subframe', false);

		expect(fake.getDestroyCalls()).toBe(0);
		expect(fake.webContents.listenerCount('did-finish-load')).toBe(1);

		fake.webContents.emit('did-finish-load');
		expect(ran).toBe(1);
	});

	it('cleans up and destroys the window on a real main-frame load failure', () => {
		errorSpy = spyOn(console, 'error').mockImplementation(() => {});
		const fake = fakeWindow({ loading: true });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});

		fake.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://app', true);

		expect(ran).toBe(0);
		expect(fake.getDestroyCalls()).toBe(1);
		expect(fake.webContents.listenerCount('did-finish-load')).toBe(0);
		expect(fake.webContents.listenerCount('did-fail-load')).toBe(0);
		expect(fake.webContents.listenerCount('destroyed')).toBe(0);
		expect(errorSpy).toHaveBeenCalled();
	});

	it('cleans up listeners when the window is destroyed before finishing load', () => {
		const fake = fakeWindow({ loading: true });
		let ran = 0;

		whenWindowReady(fake.win, () => {
			ran += 1;
		});
		fake.setDestroyed(true);
		fake.webContents.emit('destroyed');

		expect(ran).toBe(0);
		expect(fake.webContents.listenerCount('did-finish-load')).toBe(0);
		expect(fake.webContents.listenerCount('did-fail-load')).toBe(0);
		expect(fake.webContents.listenerCount('destroyed')).toBe(0);
	});
});
