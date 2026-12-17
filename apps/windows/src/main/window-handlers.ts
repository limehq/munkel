import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { createSessionSenderGuards, isMainFrameSender, type SessionWindowGetters } from './session-handlers';
import { DEFAULT_PALETTE_HOTKEY } from '../shared/accelerator';
import { IPC_CHANNELS } from '../shared/ipc-channels';
import type { DisplayInfo } from '../shared/types';
import type { PaletteHotkeyResult } from './palette-hotkey';

export function parseSafeExternalUrl(raw: unknown): string | null {
	if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
	if (/[\u0000-\u001f\u007f\s\p{Cf}]/u.test(raw) || raw.includes('\\')) return null;
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
	if (parsed.username || parsed.password) return null;
	if (!parsed.hostname || parsed.hostname.startsWith('\\')) return null;
	return parsed.href;
}

export interface WindowHandlersDeps {
	windows: SessionWindowGetters & {
		fromWebContents: (sender: WebContents) => BrowserWindow | null;
	};
	ipcMain: Pick<IpcMain, 'handle'>;
	isDev: boolean;
	showPalette: () => void;
	quitApp: () => void;
	focusNotchForReply: () => void;
	unfocusNotchAfterReply: () => void;
	setNotchInteractive: (interactive: boolean) => void;
	requestNotchHide: () => void;
	resizeNotchToContent: (contentHeight: number) => void;
	setHoverCopyActive: (active: boolean) => boolean;
	setNotchPreviewActive: (active: boolean) => void;
	openExternal: (url: string) => Promise<void>;
	startGitHubLogin: () => void;
	cancelGitHubLogin: () => void;
	checkForUpdates: () => { ok: boolean } | Promise<{ ok: boolean }>;
	installUpdate: () => { ok: boolean } | Promise<{ ok: boolean }>;
	confirmInstallUpdate: () => { ok: boolean } | Promise<{ ok: boolean }>;
	cancelInstallUpdate: () => { ok: boolean } | Promise<{ ok: boolean }>;
	getLaunchAtLogin: () => boolean;
	setLaunchAtLogin: (enabled: boolean) => boolean;
	getAutoUpdateCheck: () => boolean;
	setAutoUpdateCheck: (enabled: boolean) => boolean;
	getLastPaletteTarget: () => { channel: string | null; member: string | null };
	setLastPaletteTarget: (target: unknown) => void;
	getPaletteHotkey: () => string | null;
	setPaletteHotkey: (accelerator: unknown) => PaletteHotkeyResult;
	getAllowInScreenshots: () => boolean;
	setAllowInScreenshots: (enabled: boolean) => boolean;
	getShowOwnMessages: () => boolean;
	setShowOwnMessages: (enabled: boolean) => boolean;
	getDisplays: () => DisplayInfo[];
	getPreferredDisplay: () => number | null;
	setPreferredDisplay: (displayId: number | null) => boolean;
	showAbout: () => void;
}

export function registerWindowHandlers(deps: WindowHandlersDeps): void {
	const { isMenuSender, isAppWindowSender } = createSessionSenderGuards(deps.windows);
	const resolveWindow = deps.windows.fromWebContents;
	const isNotchSender = (sender: WebContents): boolean => {
		const notch = deps.windows.getNotchWindow();
		return notch !== null && resolveWindow(sender) === notch;
	};
	const isPaletteSender = (sender: WebContents): boolean => {
		const palette = deps.windows.getPaletteWindow();
		return palette !== null && resolveWindow(sender) === palette;
	};

	const isMenu = (event: IpcMainInvokeEvent) => isMainFrameSender(event) && isMenuSender(event.sender);
	const isNotch = (event: IpcMainInvokeEvent) => isMainFrameSender(event) && isNotchSender(event.sender);
	const isPalette = (event: IpcMainInvokeEvent) => isMainFrameSender(event) && isPaletteSender(event.sender);
	const isAppWindow = (event: IpcMainInvokeEvent) => isMainFrameSender(event) && isAppWindowSender(event.sender);

	const { ipcMain } = deps;

	ipcMain.handle(IPC_CHANNELS.HIDE_WINDOW, (event: IpcMainInvokeEvent) => {
		if (!isAppWindow(event)) return;
		resolveWindow(event.sender)?.hide();
	});
	ipcMain.handle(IPC_CHANNELS.SHOW_PALETTE, (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return;
		deps.showPalette();
	});
	ipcMain.handle(IPC_CHANNELS.QUIT_APP, (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return;
		deps.quitApp();
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_BEGIN_REPLY, (event) => {
		if (!isNotch(event)) return;
		deps.focusNotchForReply();
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_END_REPLY, (event) => {
		if (!isNotch(event)) return;
		deps.unfocusNotchAfterReply();
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_SET_INTERACTIVE, (event, interactive: boolean) => {
		if (!isNotch(event)) return;
		deps.setNotchInteractive(!!interactive);
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_EMPTY, (event) => {
		if (!isNotch(event)) return;
		deps.requestNotchHide();
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_RESIZE, (event, contentHeight: number) => {
		if (!isNotch(event)) return;
		deps.resizeNotchToContent(contentHeight);
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_SET_HOVER_COPY, (event, active: boolean) => {
		if (!isNotch(event)) {
			console.warn('[munkel] rejected notch-set-hover-copy from non-notch sender');
			return false;
		}
		return deps.setHoverCopyActive(!!active);
	});
	ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL_URL, async (event: IpcMainInvokeEvent, rawUrl: unknown) => {
		if (!isNotch(event) && !isMenu(event)) {
			console.warn('[munkel] rejected open-external-url from unauthorized sender');
			return false;
		}
		const safeHref = parseSafeExternalUrl(rawUrl);
		if (!safeHref) {
			console.warn('[munkel] rejected unsafe external URL');
			return false;
		}
		try {
			await deps.openExternal(safeHref);
			return true;
		} catch (err) {
			console.error('[munkel] shell.openExternal failed:', err);
			return false;
		}
	});
	ipcMain.handle(IPC_CHANNELS.NOTCH_SET_PREVIEW_ACTIVE, (event, active: boolean) => {
		if (!isNotch(event)) return;
		deps.setNotchPreviewActive(!!active);
	});
	ipcMain.handle(IPC_CHANNELS.START_GITHUB_LOGIN, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return;
		deps.startGitHubLogin();
	});
	ipcMain.handle(IPC_CHANNELS.CANCEL_GITHUB_LOGIN, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return;
		deps.cancelGitHubLogin();
	});
	ipcMain.handle(IPC_CHANNELS.CHECK_FOR_UPDATES, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return { ok: false };
		return deps.checkForUpdates();
	});
	ipcMain.handle(IPC_CHANNELS.INSTALL_UPDATE, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return { ok: false };
		return deps.installUpdate();
	});
	ipcMain.handle(IPC_CHANNELS.CONFIRM_INSTALL_UPDATE, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return { ok: false };
		return deps.confirmInstallUpdate();
	});
	ipcMain.handle(IPC_CHANNELS.CANCEL_INSTALL_UPDATE, async (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return { ok: false };
		return deps.cancelInstallUpdate();
	});
	ipcMain.handle(IPC_CHANNELS.GET_LAUNCH_AT_LOGIN, (event) => {
		if (!isMenu(event)) return false;
		return deps.getLaunchAtLogin();
	});
	ipcMain.handle(IPC_CHANNELS.SET_LAUNCH_AT_LOGIN, (event, enabled: boolean) => {
		if (!isMenu(event)) return false;
		return deps.setLaunchAtLogin(enabled);
	});
	ipcMain.handle(IPC_CHANNELS.GET_AUTO_UPDATE_CHECK, (event) => {
		if (!isMenu(event)) return true;
		return deps.getAutoUpdateCheck();
	});
	ipcMain.handle(IPC_CHANNELS.SET_AUTO_UPDATE_CHECK, (event, enabled: boolean) => {
		if (!isMenu(event)) return false;
		return deps.setAutoUpdateCheck(!!enabled);
	});
	ipcMain.handle(IPC_CHANNELS.GET_LAST_PALETTE_TARGET, (event) => {
		if (!isPalette(event)) return { channel: null, member: null };
		return deps.getLastPaletteTarget();
	});
	ipcMain.handle(IPC_CHANNELS.SET_LAST_PALETTE_TARGET, (event, target: unknown) => {
		if (!isPalette(event)) {
			console.warn('[munkel] rejected set-last-palette-target from non-palette sender');
			return;
		}
		deps.setLastPaletteTarget(target);
	});
	ipcMain.handle(IPC_CHANNELS.GET_PALETTE_HOTKEY, (event) => {
		if (!isMenu(event)) return DEFAULT_PALETTE_HOTKEY;
		return deps.getPaletteHotkey();
	});
	ipcMain.handle(IPC_CHANNELS.SET_PALETTE_HOTKEY, (event, accelerator: unknown) => {
		if (!isMenu(event)) {
			console.warn('[munkel] rejected set-palette-hotkey from non-menu sender');
			return { ok: false, accelerator: deps.getPaletteHotkey(), error: 'registration-failed' };
		}
		return deps.setPaletteHotkey(accelerator);
	});
	ipcMain.handle(IPC_CHANNELS.GET_IS_DEV, () => deps.isDev);
	ipcMain.handle(IPC_CHANNELS.GET_ALLOW_IN_SCREENSHOTS, (event) => {
		if (!deps.isDev) return false;
		if (!isMenu(event)) return false;
		return deps.getAllowInScreenshots();
	});
	ipcMain.handle(IPC_CHANNELS.SET_ALLOW_IN_SCREENSHOTS, (event, enabled: boolean) => {
		if (!deps.isDev) return false;
		if (!isMenu(event)) {
			console.warn('[munkel] rejected set-allow-in-screenshots from non-menu sender');
			return false;
		}
		return deps.setAllowInScreenshots(!!enabled);
	});
	ipcMain.handle(IPC_CHANNELS.GET_SHOW_OWN_MESSAGES, (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return true;
		return deps.getShowOwnMessages();
	});
	ipcMain.handle(IPC_CHANNELS.SET_SHOW_OWN_MESSAGES, (event: IpcMainInvokeEvent, enabled: unknown) => {
		if (!isMenu(event)) {
			console.warn('[munkel] rejected set-show-own-messages from non-menu sender');
			return false;
		}
		return deps.setShowOwnMessages(Boolean(enabled));
	});
	ipcMain.handle(IPC_CHANNELS.GET_DISPLAYS, (event: IpcMainInvokeEvent): DisplayInfo[] => {
		if (!isMenu(event)) return [];
		return deps.getDisplays();
	});
	ipcMain.handle(IPC_CHANNELS.GET_PREFERRED_DISPLAY, (event: IpcMainInvokeEvent): number | null => {
		if (!isMenu(event)) return null;
		return deps.getPreferredDisplay();
	});
	ipcMain.handle(IPC_CHANNELS.SET_PREFERRED_DISPLAY, (event: IpcMainInvokeEvent, displayId: unknown): boolean => {
		if (!isMenu(event)) {
			console.warn('[munkel] rejected set-preferred-display from non-menu sender');
			return false;
		}
		if (
			displayId !== null &&
			(typeof displayId !== 'number' ||
				!Number.isSafeInteger(displayId) ||
				!deps.getDisplays().some((d) => d.id === displayId))
		) {
			return false;
		}
		return deps.setPreferredDisplay(displayId);
	});
	ipcMain.handle(IPC_CHANNELS.SHOW_ABOUT, (event: IpcMainInvokeEvent) => {
		if (!isMenu(event)) return;
		deps.showAbout();
	});
}
