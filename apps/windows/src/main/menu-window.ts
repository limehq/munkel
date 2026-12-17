import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWindowUrl } from './window-url';
import { hardenWindowNavigation } from './window-security';
import { shouldReopenMenu } from './menu-dismiss';
import { debugMenu } from './logger';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let menuHiddenByBlurAt = 0;
let lastHideWasBlur = false;

export function createMenuWindow(opts: { isDismissSuppressed?: () => boolean } = {}): BrowserWindow {
	const win = new BrowserWindow({
		width: 320,
		height: 520,
		show: false,
		frame: false,
		resizable: false,
		skipTaskbar: true,
		alwaysOnTop: true,
		transparent: true,
		backgroundColor: '#00000000',
		hasShadow: true,
		thickFrame: true,
		webPreferences: {
			preload: path.join(__dirname, 'preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	win.setContentProtection(true);
	win.setAlwaysOnTop(true, 'pop-up-menu');

	const windowUrl = getWindowUrl('/menu');
	hardenWindowNavigation(win, windowUrl);
	win.loadURL(windowUrl);

	win.on('blur', () => {
		if (win.isDestroyed()) return;
		if (!win.isVisible()) return;
		if (opts.isDismissSuppressed?.()) return;
		menuHiddenByBlurAt = Date.now();
		lastHideWasBlur = true;
		win.hide();
	});

	return win;
}

export function toggleMenuWindow(win: BrowserWindow | null): void {
	if (!win) {
		debugMenu('toggleMenuWindow: win is null');
		return;
	}

	const visible = win.isVisible();
	debugMenu('toggleMenuWindow: visible=', visible, 'lastHideWasBlur=', lastHideWasBlur);

	if (visible) {
		win.hide();
		return;
	}

	const shouldShow = shouldReopenMenu({
		visible: false,
		lastHideWasBlur,
		hiddenByBlurAt: menuHiddenByBlurAt,
		now: Date.now(),
	});

	debugMenu('toggleMenuWindow: shouldShow=', shouldShow);

	if (shouldShow) {
		showMenuWindow(win);
	} else {
		debugMenu('toggleMenuWindow: guard consumed, resetting lastHideWasBlur');
		lastHideWasBlur = false;
	}
}

function positionMenuWindow(win: BrowserWindow): void {
	const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
	const { width: workWidth, height: workHeight, x: workX, y: workY } = display.workArea;

	const margin = 16;
	const winWidth = 320;
	const winHeight = 520;
	const x = Math.max(workX, workX + workWidth - winWidth - margin);
	const y = Math.max(workY, workY + workHeight - winHeight - margin);
	win.setPosition(x, y);
}

export function showMenuWindow(win: BrowserWindow | null): void {
	if (!win) return;
	debugMenu('showMenuWindow: showing and focusing');
	lastHideWasBlur = false;
	if (win.isMinimized()) {
		win.restore();
	}

	positionMenuWindow(win);

	win.show();
	win.focus();
}

export function hideMenuWindow(win: BrowserWindow | null): void {
	win?.hide();
}
