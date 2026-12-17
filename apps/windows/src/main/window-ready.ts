import type { BrowserWindow, Event } from 'electron';

export function whenWindowReady(win: BrowserWindow, run: () => void): void {
	if (win.isDestroyed()) return;
	if (win.webContents.isLoading()) {
		const onFinish = () => {
			cleanup();
			if (!win.isDestroyed()) run();
		};
		const onFail = (
			_event: Event,
			errorCode: number,
			errorDescription: string,
			_validatedURL: string,
			isMainFrame: boolean,
		) => {
			if (!isMainFrame || errorCode === -3) return;
			cleanup();
			console.error(`[munkel] window failed to load (${errorCode}): ${errorDescription}`);
			if (!win.isDestroyed()) win.destroy();
		};
		const onDestroyed = () => {
			cleanup();
		};
		const cleanup = () => {
			win.webContents.removeListener('did-finish-load', onFinish);
			win.webContents.removeListener('did-fail-load', onFail);
			win.webContents.removeListener('destroyed', onDestroyed);
		};
		win.webContents.once('did-finish-load', onFinish);
		win.webContents.on('did-fail-load', onFail);
		win.webContents.once('destroyed', onDestroyed);
		return;
	}
	run();
}
