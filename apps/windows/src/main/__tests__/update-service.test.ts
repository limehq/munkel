import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { EventEmitter } from 'node:events';
import { initUpdateService, type ScheduleFn, type UpdateSend, type UpdateService } from '../update-service';
import type { UpdateState } from '../../shared/types';
import { FakeTimers } from '../../test-support/fake-timers';

class MockAppUpdater extends EventEmitter {
	logger: unknown = null;
	autoDownload = true;
	autoInstallOnAppQuit = false;

	checkForUpdates = () => Promise.resolve({} as unknown);
	quitAndInstall = (_isSilent: boolean, _runAfter?: boolean) => {};
}

function createMockUpdater() {
	const updater = new MockAppUpdater();
	const checkSpy = {
		calls: 0,
		wrap() {
			const original = updater.checkForUpdates.bind(updater);
			updater.checkForUpdates = () => {
				this.calls += 1;
				return original();
			};
		},
	};
	const installSpy = {
		calls: 0,
		wrap() {
			const original = updater.quitAndInstall.bind(updater);
			updater.quitAndInstall = (isSilent: boolean, runAfter?: boolean) => {
				this.calls += 1;
				return original(isSilent, runAfter);
			};
		},
	};
	checkSpy.wrap();
	installSpy.wrap();
	return { updater, checkSpy, installSpy };
}

function createSend() {
	const states: UpdateState[] = [];
	const send: UpdateSend = (state) => states.push(state);
	return { send, states };
}

function createScheduledTimers() {
	const scheduled: Array<{ fn: () => void; ms: number; id: number }> = [];
	let nextId = 1;
	const schedule: ScheduleFn = (fn, ms) => {
		const id = nextId++;
		scheduled.push({ fn, ms, id });
		return id;
	};
	const clearSchedule = (id: unknown) => {
		const index = scheduled.findIndex((entry) => entry.id === id);
		if (index >= 0) {
			scheduled.splice(index, 1);
		}
	};
	return { scheduled, schedule, clearSchedule };
}

const createdServices: UpdateService[] = [];

function trackService(
	send: UpdateSend,
	options: Parameters<typeof initUpdateService>[1],
): UpdateService {
	const service = initUpdateService(send, options);
	createdServices.push(service);
	return service;
}

function disposeTrackedServices(): void {
	while (createdServices.length > 0) {
		createdServices.pop()?.dispose();
	}
}

async function flushMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

describe('initUpdateService', () => {
	let fakeTimers: FakeTimers;

	beforeEach(() => {
		fakeTimers = new FakeTimers();
		fakeTimers.install();
	});

	afterEach(() => {
		disposeTrackedServices();
		fakeTimers.restore();
	});

	it('skips auto-check in development mode', () => {
		const { updater, checkSpy } = createMockUpdater();
		const { send, states } = createSend();

		trackService(send, { autoUpdater: updater as never, isDev: true });

		expect(checkSpy.calls).toBe(0);
		expect(states).toHaveLength(0);
	});

	it('auto-checks on init in packaged mode', () => {
		const { updater, checkSpy } = createMockUpdater();
		const { send, states } = createSend();

		trackService(send, { autoUpdater: updater as never, isDev: false });

		expect(checkSpy.calls).toBe(1);
		expect(states).toHaveLength(0);
	});

	it('checks again every 24 hours in packaged mode', async () => {
		const updater = new MockAppUpdater();
		let checkCount = 0;
		updater.checkForUpdates = () => {
			checkCount += 1;
			return Promise.resolve({} as unknown);
		};
		const { send } = createSend();

		trackService(send, { autoUpdater: updater as never, isDev: false });
		expect(checkCount).toBe(1);

		await flushMicrotasks();

		fakeTimers.advance(24 * 60 * 60 * 1000);
		await flushMicrotasks();
		expect(checkCount).toBe(2);

		fakeTimers.advance(24 * 60 * 60 * 1000);
		await flushMicrotasks();
		expect(checkCount).toBe(3);
	});
});

describe('UpdateService state transitions', () => {
	let updater: MockAppUpdater;
	let states: UpdateState[];
	let fakeTimers: FakeTimers;

	beforeEach(() => {
		fakeTimers = new FakeTimers();
		fakeTimers.install();
		const mock = createMockUpdater();
		updater = mock.updater;
		const sendCapture = createSend();
		states = sendCapture.states;
		trackService(sendCapture.send, { autoUpdater: updater as never, isDev: false });
	});

	afterEach(() => {
		disposeTrackedServices();
		fakeTimers.restore();
	});

	it('transitions idle → checking → available → downloading → downloaded', () => {
		updater.emit('checking-for-update');
		expect(states.at(-1)).toEqual({ phase: 'checking' });

		updater.emit('update-available', { version: '0.2.0' });
		expect(states.at(-1)).toEqual({ phase: 'available', version: '0.2.0' });

		updater.emit('download-progress', { percent: 42 });
		expect(states.at(-1)).toEqual({ phase: 'downloading', progress: 42 });

		updater.emit('update-downloaded', { version: '0.2.0' });
		expect(states.at(-1)).toEqual({ phase: 'downloaded', version: '0.2.0' });
	});

	it('returns to idle when no update is available', () => {
		updater.emit('checking-for-update');
		updater.emit('update-not-available');
		expect(states.at(-1)).toEqual({ phase: 'idle' });
	});

	it('manual check invokes checkForUpdates', async () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});
		expect(mock.checkSpy.calls).toBe(1);
		await flushMicrotasks();
		expect(localService.check()).toEqual({ ok: true });
		expect(mock.checkSpy.calls).toBe(2);
	});

	it('install requests confirmation when an update has been downloaded', () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});
		expect(localService.install()).toEqual({ ok: false });
		expect(mock.installSpy.calls).toBe(0);

		mock.updater.emit('update-downloaded', { version: '0.2.0' });
		expect(localService.install()).toEqual({ ok: true });
		expect(mock.installSpy.calls).toBe(0);
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });

		expect(localService.confirmInstall()).toEqual({ ok: true });
		expect(mock.installSpy.calls).toBe(1);
	});

	it('skips manual check while a check is already in flight', async () => {
		const updater = new MockAppUpdater();
		let resolveCheck: (() => void) | null = null;
		let checkCount = 0;
		updater.checkForUpdates = () => {
			checkCount += 1;
			return new Promise((resolve) => {
				resolveCheck = () => resolve({} as unknown);
			});
		};

		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
		});

		expect(checkCount).toBe(1);
		expect(localService.check()).toEqual({ ok: false });
		expect(localService.check()).toEqual({ ok: false });
		expect(checkCount).toBe(1);

		expect(resolveCheck).not.toBeNull();
		resolveCheck!();
		await flushMicrotasks();

		expect(localService.check()).toEqual({ ok: true });
		expect(checkCount).toBe(2);
	});

	it('skips check and install when an update is already downloaded', () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});

		mock.updater.emit('update-downloaded', { version: '0.2.0' });
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'downloaded', version: '0.2.0' });

		expect(localService.check()).toEqual({ ok: false });
		expect(mock.checkSpy.calls).toBe(1);

		expect(localService.install()).toEqual({ ok: true });
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });
		expect(localService.confirmInstall()).toEqual({ ok: true });
		expect(localService.confirmInstall()).toEqual({ ok: false });
		expect(mock.installSpy.calls).toBe(1);
	});

	it('cancels the installation confirmation and returns to downloaded', () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});

		mock.updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });

		localService.cancelInstall();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'downloaded', version: '0.2.0' });
		expect(mock.installSpy.calls).toBe(0);
	});

	it('ignores confirmation actions outside the confirm phase', () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});

		localService.confirmInstall();
		localService.cancelInstall();
		expect(mock.installSpy.calls).toBe(0);
		expect(sendCapture.states).toHaveLength(0);
	});

	it('recovers from a synchronous quitAndInstall failure', () => {
		const updater = new MockAppUpdater();
		updater.quitAndInstall = () => {
			throw new Error('installer launch failed');
		};
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();

		expect(sendCapture.states.at(-1)).toEqual({ phase: 'error', error: 'Update check failed.' });

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });
	});

	it('ignores cancel while an install is already in flight', () => {
		const updater = new MockAppUpdater();
		const sendCapture = createSend();
		const timers = createScheduledTimers();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
			schedule: timers.schedule,
			clearSchedule: timers.clearSchedule,
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });
		expect(timers.scheduled).toHaveLength(1);
		expect(timers.scheduled[0]!.ms).toBe(8_000);

		localService.cancelInstall();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });

		timers.scheduled[0]!.fn();
		expect(sendCapture.states.at(-1)).toEqual({
			phase: 'error',
			error: 'Update install failed: the installer did not launch. Try confirming again or install the update manually.',
		});
	});

	it('recovers the update flow after quit-and-install returns without quitting', async () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const timers = createScheduledTimers();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
			autoCheckEnabled: false,
			schedule: timers.schedule,
			clearSchedule: timers.clearSchedule,
		});

		mock.updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();
		expect(localService.cancelInstall()).toEqual({ ok: false });

		timers.scheduled[0]!.fn();
		expect(sendCapture.states.at(-1)?.phase).toBe('error');
		expect(sendCapture.states.at(-1)?.error).toContain('installer did not launch');

		expect(localService.check()).toEqual({ ok: true });
		await flushMicrotasks();
		mock.updater.emit('update-downloaded', { version: '0.2.1' });
		expect(localService.install()).toEqual({ ok: true });
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.1' });
		expect(localService.confirmInstall()).toEqual({ ok: true });
		expect(mock.installSpy.calls).toBe(2);
	});

	it('does not arm quit detection when quitAndInstall throws synchronously', () => {
		const updater = new MockAppUpdater();
		updater.quitAndInstall = () => {
			throw new Error('installer launch failed');
		};
		const sendCapture = createSend();
		const timers = createScheduledTimers();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
			schedule: timers.schedule,
			clearSchedule: timers.clearSchedule,
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();

		expect(timers.scheduled).toHaveLength(0);
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'error', error: 'Update check failed.' });
	});

	it('dispose cancels a pending quit detection', () => {
		const updater = new MockAppUpdater();
		const sendCapture = createSend();
		const timers = createScheduledTimers();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
			schedule: timers.schedule,
			clearSchedule: timers.clearSchedule,
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();
		expect(timers.scheduled).toHaveLength(1);
		const pendingDetection = timers.scheduled[0]!.fn;

		localService.dispose();
		expect(timers.scheduled).toHaveLength(0);

		pendingDetection();
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });
	});

	it('drives quit detection with injected fake timers', () => {
		const updater = new MockAppUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
			schedule: (fn, ms) => setTimeout(fn, ms),
			clearSchedule: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		localService.install();
		localService.confirmInstall();

		fakeTimers.advance(7_999);
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'confirm', version: '0.2.0' });

		fakeTimers.advance(1);
		expect(sendCapture.states.at(-1)?.phase).toBe('error');
	});

	it('skips checks while another update flow is in progress', () => {
		const mock = createMockUpdater();
		const sendCapture = createSend();
		const localService = trackService(sendCapture.send, {
			autoUpdater: mock.updater as never,
			isDev: false,
		});

		mock.updater.emit('update-available', { version: '0.2.0' });
		localService.check();
		expect(mock.checkSpy.calls).toBe(1);

		mock.updater.emit('download-progress', { percent: 42 });
		localService.check();
		expect(mock.checkSpy.calls).toBe(1);

		mock.updater.emit('update-downloaded', { version: '0.2.0' });
		localService.check();
		expect(mock.checkSpy.calls).toBe(1);
	});

	it('clears stale downloaded version on idle and error', () => {
		const updater = new MockAppUpdater();
		const sendCapture = createSend();
		trackService(sendCapture.send, {
			autoUpdater: updater as never,
			isDev: false,
		});

		updater.emit('update-downloaded', { version: '0.2.0' });
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'downloaded', version: '0.2.0' });

		updater.emit('update-not-available');
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'idle' });

		updater.emit('update-downloaded', { version: '0.3.0' });
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'downloaded', version: '0.3.0' });

		updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
		expect(sendCapture.states.at(-1)).toEqual({ phase: 'error', error: 'Update check failed: network error.' });
	});
});

describe('UpdateService auto-check toggle (Plan 12 P3.7)', () => {
	let fakeTimers: FakeTimers;

	beforeEach(() => {
		fakeTimers = new FakeTimers();
		fakeTimers.install();
	});

	afterEach(() => {
		disposeTrackedServices();
		fakeTimers.restore();
	});

	it('does not perform the launch check when autoCheckEnabled is false', () => {
		const { updater, checkSpy } = createMockUpdater();
		const { send, states } = createSend();

		trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: false });

		expect(checkSpy.calls).toBe(0);
		expect(states).toHaveLength(0);
	});

	it('does not start the periodic loop when autoCheckEnabled is false', async () => {
		const updater = new MockAppUpdater();
		let checkCount = 0;
		updater.checkForUpdates = () => {
			checkCount += 1;
			return Promise.resolve({} as unknown);
		};
		const { send } = createSend();

		trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: false });
		expect(checkCount).toBe(0);

		fakeTimers.advance(24 * 60 * 60 * 1000);
		await flushMicrotasks();
		expect(checkCount).toBe(0);
	});

	it('setAutoCheckEnabled(true) starts the periodic loop at runtime', async () => {
		const updater = new MockAppUpdater();
		let checkCount = 0;
		updater.checkForUpdates = () => {
			checkCount += 1;
			return Promise.resolve({} as unknown);
		};
		const { send } = createSend();

		const service = trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: false });
		expect(checkCount).toBe(0);

		service.setAutoCheckEnabled(true);
		expect(checkCount).toBe(0);

		fakeTimers.advance(24 * 60 * 60 * 1000);
		await flushMicrotasks();
		expect(checkCount).toBe(1);
	});

	it('setAutoCheckEnabled(false) stops an in-progress periodic loop', async () => {
		const updater = new MockAppUpdater();
		let checkCount = 0;
		updater.checkForUpdates = () => {
			checkCount += 1;
			return Promise.resolve({} as unknown);
		};
		const { send } = createSend();

		const service = trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: true });
		expect(checkCount).toBe(1);

		await flushMicrotasks();

		service.setAutoCheckEnabled(false);

		fakeTimers.advance(24 * 60 * 60 * 1000);
		await flushMicrotasks();
		expect(checkCount).toBe(1);
	});

	it('manual check() still works while auto-check is disabled', () => {
		const { updater, checkSpy } = createMockUpdater();
		const { send } = createSend();

		const service = trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: false });
		expect(checkSpy.calls).toBe(0);

		service.check();
		expect(checkSpy.calls).toBe(1);
	});

	it('is a no-op to disable twice in a row (does not throw or double-clear)', () => {
		const { updater } = createMockUpdater();
		const { send } = createSend();

		const service = trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: false });
		service.setAutoCheckEnabled(false);
		service.setAutoCheckEnabled(false);
	});

	it('keeps updater listeners after disabling and re-enabling auto-check', () => {
		const { updater } = createMockUpdater();
		const { send, states } = createSend();

		const service = trackService(send, { autoUpdater: updater as never, isDev: false, autoCheckEnabled: true });
		service.setAutoCheckEnabled(false);
		service.setAutoCheckEnabled(true);

		updater.emit('update-available', { version: '0.2.0' });
		expect(states.at(-1)).toEqual({ phase: 'available', version: '0.2.0' });

		updater.emit('update-downloaded', { version: '0.2.0' });
		expect(states.at(-1)).toEqual({ phase: 'downloaded', version: '0.2.0' });

		updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
		expect(states.at(-1)).toEqual({ phase: 'error', error: 'Update check failed: network error.' });
	});
});

describe('UpdateService error handling', () => {
	afterEach(() => {
		disposeTrackedServices();
	});

	it('reports a user-friendly message for signature errors', () => {
		const { updater } = createMockUpdater();
		const { send, states } = createSend();
		trackService(send, { autoUpdater: updater as never, isDev: false });

		updater.emit('error', new Error('Code signature verification failed'));
		expect(states.at(-1)?.phase).toBe('error');
		expect(states.at(-1)?.error).toContain('not signed');
	});

	it('reports a user-friendly message for network errors', () => {
		const { updater } = createMockUpdater();
		const { send, states } = createSend();
		trackService(send, { autoUpdater: updater as never, isDev: false });

		updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
		expect(states.at(-1)?.phase).toBe('error');
		expect(states.at(-1)?.error).toBe('Update check failed: network error.');
	});

	it('does not leak raw error details for generic failures', () => {
		const { updater } = createMockUpdater();
		const { send, states } = createSend();
		trackService(send, { autoUpdater: updater as never, isDev: false });

		updater.emit('error', new Error('internal C:\\Users\\secret\\path leaked'));
		expect(states.at(-1)?.phase).toBe('error');
		expect(states.at(-1)?.error).toBe('Update check failed.');
		expect(states.at(-1)?.error).not.toContain('secret');
	});

	it('does not send IPC when an in-flight checkForUpdates rejects after dispose()', async () => {
		let rejectCheck!: (err: Error) => void;
		const updater = new MockAppUpdater();
		updater.checkForUpdates = () =>
			new Promise((_resolve, reject) => {
				rejectCheck = reject;
			});
		const { send, states } = createSend();
		const service = trackService(send, { autoUpdater: updater as never, isDev: false });

		service.dispose();
		rejectCheck(new Error('late network failure'));
		await Promise.resolve();
		await Promise.resolve();

		expect(states).toHaveLength(0);
	});
});
