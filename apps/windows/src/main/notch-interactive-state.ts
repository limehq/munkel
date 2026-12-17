import type { BrowserWindow } from 'electron';

const state = {
	notchInteractive: false,
	previewActive: false,
};

export function setNotchInteractive(value: boolean): void {
	state.notchInteractive = value;
}

export function getNotchInteractive(): boolean {
	return state.notchInteractive;
}

export function setPreviewActive(value: boolean): void {
	state.previewActive = value;
}

export function getPreviewActive(): boolean {
	return state.previewActive;
}

export function resetNotchInteractiveState(): void {
	state.notchInteractive = false;
	state.previewActive = false;
}

export function syncNotchMouseInteractiveState(notchWindow: BrowserWindow | null): void {
	if (!notchWindow || notchWindow.isDestroyed()) return;
	const ignore = !state.previewActive && !state.notchInteractive;
	try {
		notchWindow.setIgnoreMouseEvents(ignore, { forward: true });
	} catch (err) {
		console.error('[munkel] setIgnoreMouseEvents failed:', err);
	}
}
