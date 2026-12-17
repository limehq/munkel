import { autoUpdater as defaultAutoUpdater, type AppUpdater } from 'electron-updater';
import type { UpdatePhase, UpdateState } from '../shared/types';

export type { UpdatePhase, UpdateState } from '../shared/types';

export type UpdateSend = (state: UpdateState) => void;

export type ScheduleFn = (fn: () => void, ms: number) => unknown;
export type ClearScheduleFn = (id: unknown) => void;

export interface UpdateService {
	check: () => { ok: boolean };
	install: () => { ok: boolean };
	confirmInstall: () => { ok: boolean };
	cancelInstall: () => { ok: boolean };
	dispose: () => void;
	setAutoCheckEnabled: (enabled: boolean) => void;
}

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const QUIT_DETECTION_MS = 8_000;

function isSignatureError(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	const message = String((error as Error).message ?? '').toLowerCase();
	return message.includes('signature') || message.includes('codesign');
}

function userMessageForError(error: unknown): string {
	if (isSignatureError(error)) {
		return 'Update failed: the downloaded installer is not signed. Unsigned beta builds require signature verification to be disabled.';
	}
	const message = String((error as Error | undefined)?.message ?? '').toLowerCase();
	if (
		message.includes('net::') ||
		message.includes('network') ||
		message.includes('econnrefused') ||
		message.includes('econnreset') ||
		message.includes('etimedout') ||
		message.includes('enotfound') ||
		message.includes('getaddrinfo')
	) {
		return 'Update check failed: network error.';
	}
	if (message.includes('certificate') || message.includes('tls') || message.includes('ssl')) {
		return 'Update check failed: secure connection error.';
	}
	return 'Update check failed.';
}

function quitInstallFailureMessage(): string {
	return 'Update install failed: the installer did not launch. Try confirming again or install the update manually.';
}

function defaultSchedule(fn: () => void, ms: number): unknown {
	const id = setTimeout(fn, ms);
	if (id && typeof (id as NodeJS.Timeout).unref === 'function') {
		(id as NodeJS.Timeout).unref();
	}
	return id;
}

function defaultClearSchedule(id: unknown): void {
	clearTimeout(id as Parameters<typeof clearTimeout>[0]);
}

class UpdateServiceImpl implements UpdateService {
	private phase: UpdatePhase = 'idle';
	private error?: string;
	private downloadedVersion?: string;
	private intervalId: ReturnType<typeof setInterval> | null = null;
	private checking = false;
	private installing = false;
	private quitDetectionId: unknown = null;
	private disposed = false;
	private autoCheckEnabled: boolean;
	private readonly send: UpdateSend;
	private readonly autoUpdater: AppUpdater;
	private readonly isDev: boolean;
	private readonly schedule: ScheduleFn;
	private readonly clearSchedule: ClearScheduleFn;

	constructor(
		send: UpdateSend,
		autoUpdater: AppUpdater,
		isDev: boolean,
		autoCheckEnabled: boolean,
		schedule: ScheduleFn,
		clearSchedule: ClearScheduleFn,
	) {
		this.send = send;
		this.autoUpdater = autoUpdater;
		this.isDev = isDev;
		this.autoCheckEnabled = autoCheckEnabled;
		this.schedule = schedule;
		this.clearSchedule = clearSchedule;

		this.autoUpdater.logger = null;
		this.autoUpdater.autoDownload = true;
		this.autoUpdater.autoInstallOnAppQuit = false;

		this.autoUpdater.on('checking-for-update', () => {
			this.setPhase('checking');
		});

		this.autoUpdater.on('update-available', (info) => {
			this.setPhase('available', { version: info.version });
		});

		this.autoUpdater.on('update-not-available', () => {
			this.setPhase('idle');
		});

		this.autoUpdater.on('download-progress', (progress) => {
			this.setPhase('downloading', { progress: progress.percent });
		});

		this.autoUpdater.on('update-downloaded', (info) => {
			this.downloadedVersion = info.version;
			this.setPhase('downloaded', { version: info.version });
		});

		this.autoUpdater.on('error', (error) => {
			console.error('[update-service] autoUpdater error:', error);
			this.setPhase('error', { error: userMessageForError(error) });
		});
	}

	check(): { ok: boolean } {
		if (this.disposed || this.isDev || this.checking) return { ok: false };
		if (
			this.phase === 'available' ||
			this.phase === 'downloading' ||
			this.phase === 'downloaded' ||
			this.phase === 'confirm'
		) {
			return { ok: false };
		}
		this.checking = true;
		this.autoUpdater
			.checkForUpdates()
			.catch((error: unknown) => {
				console.error('[update-service] checkForUpdates rejected:', error);
				this.setPhase('error', { error: userMessageForError(error) });
			})
			.finally(() => {
				this.checking = false;
			});
		return { ok: true };
	}

	install(): { ok: boolean } {
		if (this.disposed || this.phase !== 'downloaded' || this.installing) return { ok: false };
		this.setPhase('confirm', { version: this.downloadedVersion });
		return { ok: true };
	}

	confirmInstall(): { ok: boolean } {
		if (this.disposed || this.phase !== 'confirm' || this.installing) return { ok: false };
		this.installing = true;
		try {
			this.autoUpdater.quitAndInstall(false, true);
		} catch (error) {
			this.installing = false;
			this.setPhase('error', { error: userMessageForError(error) });
			return { ok: false };
		}
		this.armQuitDetection();
		return { ok: true };
	}

	cancelInstall(): { ok: boolean } {
		if (this.disposed || this.phase !== 'confirm' || this.installing) return { ok: false };
		this.setPhase('downloaded', { version: this.downloadedVersion });
		return { ok: true };
	}
	startPeriodicCheck(): void {
		if (this.isDev || !this.autoCheckEnabled || this.intervalId !== null) return;
		this.intervalId = setInterval(() => this.check(), CHECK_INTERVAL_MS);
	}

	stopPeriodicCheck(): void {
		if (this.intervalId !== null) {
			clearInterval(this.intervalId);
			this.intervalId = null;
		}
	}

	setAutoCheckEnabled(enabled: boolean): void {
		this.autoCheckEnabled = enabled;
		if (enabled) {
			this.startPeriodicCheck();
		} else {
			this.stopPeriodicCheck();
		}
	}

	dispose(): void {
		this.disposed = true;
		this.clearQuitDetection();
		this.stopPeriodicCheck();
		this.autoUpdater.removeAllListeners();
	}

	private armQuitDetection(): void {
		this.clearQuitDetection();
		this.quitDetectionId = this.schedule(() => this.onQuitDetectionTimeout(), QUIT_DETECTION_MS);
	}

	private clearQuitDetection(): void {
		if (this.quitDetectionId !== null) {
			this.clearSchedule(this.quitDetectionId);
			this.quitDetectionId = null;
		}
	}

	private onQuitDetectionTimeout(): void {
		this.quitDetectionId = null;
		if (this.disposed || !this.installing) return;
		this.installing = false;
		this.setPhase('error', { error: quitInstallFailureMessage() });
	}

	private setPhase(phase: UpdatePhase, extras: { version?: string; progress?: number; error?: string } = {}): void {
		if (this.disposed) return;
		this.phase = phase;
		if (extras.error !== undefined) {
			this.error = extras.error;
		} else if (phase !== 'error') {
			this.error = undefined;
		}
		if (phase === 'idle' || phase === 'error') {
			this.downloadedVersion = undefined;
		} else if (extras.version !== undefined) {
			this.downloadedVersion = extras.version;
		}

		const state: UpdateState = { phase };
		if (extras.version !== undefined) {
			state.version = extras.version;
		} else if ((phase === 'available' || phase === 'downloaded' || phase === 'confirm') && this.downloadedVersion !== undefined) {
			state.version = this.downloadedVersion;
		}
		if (extras.progress !== undefined) {
			state.progress = extras.progress;
		}
		if (this.error !== undefined) {
			state.error = this.error;
		}
		this.send(state);
	}
}

function defaultIsDev(): boolean {
	return false;
}

export function initUpdateService(
	send: UpdateSend,
	options: {
		autoUpdater?: AppUpdater;
		isDev?: boolean;
		autoCheckEnabled?: boolean;
		schedule?: ScheduleFn;
		clearSchedule?: ClearScheduleFn;
	} = {},
): UpdateService {
	let autoUpdater = options.autoUpdater;
	if (!autoUpdater) {
		try {
			autoUpdater = defaultAutoUpdater as AppUpdater;
		} catch (err) {
			console.error('[update-service] autoUpdater unavailable:', err);
			return new NoopUpdateService(send);
		}
	}
	const isDev = options.isDev ?? defaultIsDev();
	const autoCheckEnabled = options.autoCheckEnabled ?? true;
	const schedule = options.schedule ?? defaultSchedule;
	const clearSchedule = options.clearSchedule ?? defaultClearSchedule;
	const service = new UpdateServiceImpl(send, autoUpdater, isDev, autoCheckEnabled, schedule, clearSchedule);

	if (!isDev && autoCheckEnabled) {
		service.check();
	}
	service.startPeriodicCheck();

	return service;
}

class NoopUpdateService implements UpdateService {
	constructor(private readonly send: UpdateSend) {
		this.send({ phase: 'idle' });
	}
	check(): { ok: boolean } {
		return { ok: false };
	}
	install(): { ok: boolean } {
		return { ok: false };
	}
	confirmInstall(): { ok: boolean } {
		return { ok: false };
	}
	cancelInstall(): { ok: boolean } {
		return { ok: false };
	}
	dispose(): void {}
	setAutoCheckEnabled(_enabled: boolean): void {}
}
