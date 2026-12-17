import type { BrowserWindow } from 'electron';
import type { NotchMessage } from '../shared/types';

export interface NotchDispatchDeps {
	ensureNotchWindow: () => BrowserWindow;
	whenWindowReady: (win: BrowserWindow, fn: () => void) => void;
	updateNotch: (win: BrowserWindow, data: NotchMessage) => void;
	showNotch: (win: BrowserWindow) => void;
	sendNotchMessage?: (win: BrowserWindow, data: NotchMessage) => void;
}

export function showNotchMessage(
	message: NotchMessage,
	deps: NotchDispatchDeps,
	opts?: { silent?: boolean },
): void {
	const win = deps.ensureNotchWindow();
	const send =
		deps.sendNotchMessage ??
		((target: BrowserWindow, data: NotchMessage) => {
			target.webContents.send('notch-message', data);
		});
	if (message.silent) {
		deps.whenWindowReady(win, () => {
			send(win, message);
		});
		return;
	}
	const payload: NotchMessage = { ...message, silent: opts?.silent ?? false };
	deps.whenWindowReady(win, () => {
		deps.updateNotch(win, payload);
		deps.showNotch(win);
		send(win, payload);
	});
}
