import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWindowUrl } from './window-url';
import { hardenWindowNavigation } from './window-security';
import {
	resolveTargetDisplay,
	type NotchWindowDeps,
	type NotchWindowDisplay,
} from './notch-window';
import { PUSH_CHANNELS } from '../shared/ipc-channels';

export type PaletteWindowDeps = NotchWindowDeps;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PALETTE_WIDTH = 640;
const PALETTE_HEIGHT = 440;

function createElectronWindow(
	options: BrowserWindowConstructorOptions,
	deps: Pick<PaletteWindowDeps, 'createWindow'>,
): BrowserWindow {
	return deps.createWindow(options);
}

export function getPalettePosition(display: NotchWindowDisplay): { x: number; y: number } {
	const { x: workX, y: workY, width, height } = display.workArea;
	return {
		x: Math.round(workX + (width - PALETTE_WIDTH) / 2),
		y: Math.round(workY + (height - PALETTE_HEIGHT) / 2),
	};
}

export function positionPaletteWindow(
	win: BrowserWindow | null,
	preferredDisplayId: number | null | undefined,
	deps: Pick<PaletteWindowDeps, 'screen'>,
): void {
	if (!win || win.isDestroyed()) return;
	const display = resolveTargetDisplay(preferredDisplayId, deps);
	const { x, y } = getPalettePosition(display);
	win.setPosition(x, y);
}

export function createPaletteWindow(
	getPreferredDisplayId: (() => number | null) | undefined,
	deps: PaletteWindowDeps,
): BrowserWindow {
	const win = createElectronWindow(
		{
			width: PALETTE_WIDTH,
			height: PALETTE_HEIGHT,
			show: false,
			frame: false,
			transparent: true,
			backgroundColor: '#00000000',
			alwaysOnTop: true,
			skipTaskbar: true,
			resizable: false,
			hasShadow: true,
			thickFrame: true,
			webPreferences: {
				preload: path.join(__dirname, 'preload.cjs'),
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		},
		deps,
	);

	win.setContentProtection(true);
	positionPaletteWindow(win, getPreferredDisplayId?.() ?? null, deps);

	const windowUrl = getWindowUrl('/palette');
	hardenWindowNavigation(win, windowUrl);
	win.loadURL(windowUrl);
	return win;
}

let pendingPaletteHide: ReturnType<typeof setTimeout> | null = null;

function clearPendingPaletteHide(): void {
	if (!pendingPaletteHide) return;
	clearTimeout(pendingPaletteHide);
	pendingPaletteHide = null;
}

export function showPalette(win: BrowserWindow | null): void {
	if (!win || win.isDestroyed()) return;
	clearPendingPaletteHide();
	win.show();
	win.focus();
	if (!win.webContents.isDestroyed?.()) {
		win.webContents.send(PUSH_CHANNELS.PALETTE_SHOW);
	}
}

export function hidePalette(win: BrowserWindow | null): void {
	if (!win || win.isDestroyed()) return;
	clearPendingPaletteHide();
	if (!win.webContents.isDestroyed?.()) {
		win.webContents.send(PUSH_CHANNELS.PALETTE_HIDE);
	}
	pendingPaletteHide = setTimeout(() => {
		pendingPaletteHide = null;
		if (!win.isDestroyed()) win.hide();
	}, 150);
}
