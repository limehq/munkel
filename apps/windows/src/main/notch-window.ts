import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWindowUrl } from './window-url';
import { hardenWindowNavigation } from './window-security';
import { unfocusNotchAfterReply } from './notch-focus';
import { resetNotchInteractiveState } from './notch-interactive-state';
import type { NotchMessage } from '../shared/types';
import { PUSH_CHANNELS } from '../shared/ipc-channels';

export interface NotchWindowDisplay {
	id: number;
	workArea: Electron.Rectangle;
}

export interface NotchWindowScreen {
	getPrimaryDisplay(): NotchWindowDisplay;
	getAllDisplays?(): NotchWindowDisplay[];
	getDisplayNearestPoint?(point: { x: number; y: number }): NotchWindowDisplay;
}

export type WindowFactory = (options: BrowserWindowConstructorOptions) => BrowserWindow;

export interface NotchWindowDeps {
	screen: NotchWindowScreen;
	createWindow: WindowFactory;
}

function getElectronScreen(deps: Pick<NotchWindowDeps, 'screen'>): NotchWindowScreen {
	return deps.screen;
}

function createElectronWindow(
	options: BrowserWindowConstructorOptions,
	deps: Pick<NotchWindowDeps, 'createWindow'>,
): BrowserWindow {
	return deps.createWindow(options);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const NOTCH_WIDTH = 280;
export const NOTCH_DEFAULT_HEIGHT = 180;
export const NOTCH_MIN_HEIGHT = 40;
export const NOTCH_MAX_HEIGHT = 480;
const NOTCH_HIDE_DELAY_MS = 250;

export function clampNotchHeight(contentHeight: number): number {
	if (!Number.isFinite(contentHeight) || contentHeight <= 0) return NOTCH_DEFAULT_HEIGHT;
	return Math.min(NOTCH_MAX_HEIGHT, Math.max(NOTCH_MIN_HEIGHT, Math.ceil(contentHeight)));
}

const NOTCH_RESIZE_TOLERANCE_PX = 1;

let compactBounds: Electron.Rectangle | null = null;
let previewActive = false;

export function isNotchPreviewActive(): boolean {
	return previewActive;
}

export function resizeNotchToContent(win: BrowserWindow | null, contentHeight: number): void {
	if (!win) return;
	if (previewActive) return;
	const height = clampNotchHeight(contentHeight);
	const [currentWidth, currentHeight] = win.getSize();
	if (Math.abs(currentHeight - height) <= NOTCH_RESIZE_TOLERANCE_PX) return;
	const wasResizable = win.isResizable();
	if (!wasResizable) win.setResizable(true);
	win.setSize(currentWidth, height);
	if (!wasResizable) win.setResizable(false);
}

export function setNotchPreviewActive(
	win: BrowserWindow | null,
	active: boolean,
	deps: Pick<NotchWindowDeps, 'screen'>,
): void {
	if (!win) return;
	if (win.isDestroyed()) return;
	if (active === previewActive) return;
	const wasResizable = win.isResizable();
	if (!wasResizable) win.setResizable(true);
	if (active) {
		compactBounds = win.getBounds();
		previewActive = true;
		const bounds = compactBounds;
		const targetScreen = getElectronScreen(deps);
		const display =
			targetScreen.getDisplayNearestPoint?.({ x: bounds.x, y: bounds.y }) ??
			targetScreen.getPrimaryDisplay();
		win.setBounds(display.workArea);
		win.setIgnoreMouseEvents(false, { forward: true });
		win.setFocusable(true);
		win.focus();
	} else {
		previewActive = false;
		if (compactBounds) {
			win.setBounds(compactBounds);
			compactBounds = null;
		}
		win.setFocusable(false);
	}
	if (!wasResizable) win.setResizable(false);
}

let pendingHide: ReturnType<typeof setTimeout> | null = null;

function clearPendingHide(): void {
	if (!pendingHide) return;
	clearTimeout(pendingHide);
	pendingHide = null;
}

export function resolveTargetDisplay(
	preferredDisplayId: number | null | undefined,
	deps: Pick<NotchWindowDeps, 'screen'>,
): NotchWindowDisplay {
	const targetScreen = getElectronScreen(deps);
	if (
		typeof preferredDisplayId === 'number' &&
		Number.isFinite(preferredDisplayId) &&
		typeof targetScreen.getAllDisplays === 'function'
	) {
		const match = targetScreen.getAllDisplays().find((d) => d.id === preferredDisplayId);
		if (match) return match;
	}
	return targetScreen.getPrimaryDisplay();
}

export function getNotchPosition(display: NotchWindowDisplay, width = NOTCH_WIDTH): { x: number; y: number } {
	const { x: workX, y: workY, width: workWidth } = display.workArea;
	return {
		x: Math.round(workX + (workWidth - width) / 2),
		y: workY,
	};
}

export function repositionNotchWindow(
	win: BrowserWindow | null,
	preferredDisplayId: number | null | undefined,
	deps: Pick<NotchWindowDeps, 'screen'>,
): void {
	if (!win || win.isDestroyed()) return;
	const display = resolveTargetDisplay(preferredDisplayId, deps);
	const { x, y } = getNotchPosition(display);
	if (previewActive) {
		compactBounds = {
			x,
			y,
			width: compactBounds?.width ?? NOTCH_WIDTH,
			height: compactBounds?.height ?? NOTCH_DEFAULT_HEIGHT,
		};
		const wasResizable = win.isResizable();
		if (!wasResizable) win.setResizable(true);
		win.setBounds(display.workArea);
		if (!wasResizable) win.setResizable(false);
		return;
	}
	win.setPosition(x, y);
}

export function createNotchWindow(
	getPreferredDisplayId: (() => number | null) | undefined,
	deps: NotchWindowDeps,
): BrowserWindow {
	clearPendingHide();
	previewActive = false;
	compactBounds = null;
	resetNotchInteractiveState();
	const initialDisplay = resolveTargetDisplay(getPreferredDisplayId?.() ?? null, deps);
	const initialPos = getNotchPosition(initialDisplay);

	const win = createElectronWindow(
		{
			width: NOTCH_WIDTH,
			height: NOTCH_DEFAULT_HEIGHT,
			show: false,
			frame: false,
			transparent: true,
			backgroundColor: '#00000000',
			alwaysOnTop: true,
			skipTaskbar: true,
			resizable: false,
			focusable: false,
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
	win.setPosition(initialPos.x, initialPos.y);

	const windowUrl = getWindowUrl('/notch');
	hardenWindowNavigation(win, windowUrl);
	win.loadURL(windowUrl);
	win.on('ready-to-show', () => {
		const readyDisplay = resolveTargetDisplay(getPreferredDisplayId?.() ?? null, deps);
		const readyPos = getNotchPosition(readyDisplay);
		win.setPosition(readyPos.x, readyPos.y);
	});
	return win;
}

export function showNotch(win: BrowserWindow | null): void {
	if (!win || win.isDestroyed?.()) return;
	clearPendingHide();
	win.showInactive();
	if (!win.webContents.isDestroyed?.()) {
		win.webContents.send(PUSH_CHANNELS.NOTCH_SHOW);
	}
}

export function requestNotchHide(win: BrowserWindow | null): void {
	if (!win || win.isDestroyed?.()) return;
	unfocusNotchAfterReply(win);
	if (!win.webContents.isDestroyed?.()) {
		win.webContents.send(PUSH_CHANNELS.NOTCH_HIDE);
	}
	clearPendingHide();
	pendingHide = setTimeout(() => {
		pendingHide = null;
		if (!win.isDestroyed?.()) win.hide();
	}, NOTCH_HIDE_DELAY_MS);
}

export function updateNotch(win: BrowserWindow | null, data: NotchMessage): void {
	if (!win || win.isDestroyed?.() || win.webContents.isDestroyed?.()) return;
	win.webContents.send(PUSH_CHANNELS.NOTCH_UPDATE, data);
}
