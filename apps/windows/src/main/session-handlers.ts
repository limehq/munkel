import type {
	BrowserWindow,
	IpcMain,
	IpcMainInvokeEvent,
	NativeImage,
	OpenDialogOptions,
	OpenDialogReturnValue,
	WebContents,
} from 'electron';
import { rmdirSync, unlinkSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clampMessageText } from '@munkel/shared-wire/message-limits';
import type { AppState } from './session-store';
import type { GitHubLoginService } from './github-login';
import type { PresenceMonitor } from './presence-monitor';
import type { PresenceStatus } from '../shared/types';
import {
	addOwnedClipboardTempPath,
	cleanupClipboardTempPaths,
	createClipboardTempDir,
	discardClipboardTempPath,
	removeOwnedClipboardTempFilesSync,
	saveClipboardImageToTemp,
	sweepClipboardTempFiles,
} from './clipboard-image-save';
import { IPC_CHANNELS } from '../shared/ipc-channels';
import { isSafeLocalImagePath } from './image-album-send';

const MAX_AVATAR_DATA_CHARS = 32 * 1024;

export interface SessionWindowGetters {
	getMenuWindow: () => BrowserWindow | null;
	getPaletteWindow: () => BrowserWindow | null;
	getNotchWindow: () => BrowserWindow | null;
	fromWebContents: (sender: WebContents) => BrowserWindow | null;
}

export interface SessionSenderGuards {
	isMenuSender: (sender: WebContents) => boolean;
	isNotchSender: (sender: WebContents) => boolean;
	isImagePasteSender: (sender: WebContents) => boolean;
	isAppWindowSender: (sender: WebContents) => boolean;
}

export function createSessionSenderGuards(windows: SessionWindowGetters): SessionSenderGuards {
	const resolveWindow = windows.fromWebContents;
	const isMenuSender = (sender: WebContents): boolean => {
		const menu = windows.getMenuWindow();
		return menu !== null && resolveWindow(sender) === menu;
	};
	const isNotchSender = (sender: WebContents): boolean => {
		const notch = windows.getNotchWindow();
		return notch !== null && resolveWindow(sender) === notch;
	};
	const isImagePasteSender = (sender: WebContents): boolean => {
		const win = resolveWindow(sender);
		if (win === null) return false;
		const menu = windows.getMenuWindow();
		const palette = windows.getPaletteWindow();
		return (menu !== null && win === menu) || (palette !== null && win === palette);
	};
	const isAppWindowSender = (sender: WebContents): boolean => {
		const win = resolveWindow(sender);
		if (win === null) return false;
		const menu = windows.getMenuWindow();
		const palette = windows.getPaletteWindow();
		const notch = windows.getNotchWindow();
		return (
			(menu !== null && win === menu) ||
			(palette !== null && win === palette) ||
			(notch !== null && win === notch)
		);
	};
	return { isMenuSender, isNotchSender, isImagePasteSender, isAppWindowSender };
}

function isPresenceStatus(value: unknown): value is PresenceStatus {
	return value === 'online' || value === 'dnd' || value === 'away';
}

export function isMainFrameSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): boolean {
	if (!event.senderFrame) return true;
	return event.senderFrame === event.sender.mainFrame;
}

export interface SessionHandlerOptions {
	isImagePasteSender?: (sender: WebContents) => boolean;
	isMenuSender?: (sender: WebContents) => boolean;
	isNotchSender?: (sender: WebContents) => boolean;
	isAppWindowSender?: (sender: WebContents) => boolean;
	windows?: SessionWindowGetters;
	ipcMain: Pick<IpcMain, 'handle'>;
	app: {
		on: (event: 'will-quit', listener: () => void) => void;
	};
	dialog: {
		showOpenDialog: (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;
	};
	clipboard: {
		readImage: () => NativeImage | Promise<NativeImage>;
	};
}

export function registerSessionHandlers(
	appState: AppState,
	githubLoginService: GitHubLoginService,
	presenceMonitor: PresenceMonitor,
	options: SessionHandlerOptions,
): void {
	const guards = options.windows ? createSessionSenderGuards(options.windows) : null;
	const isMenuSender = options.isMenuSender ?? guards?.isMenuSender ?? (() => false);
	const isNotchSender = options.isNotchSender ?? guards?.isNotchSender ?? (() => false);
	const isImagePasteSender = options.isImagePasteSender ?? guards?.isImagePasteSender ?? (() => false);
	const isAppWindowSender = options.isAppWindowSender ?? guards?.isAppWindowSender ?? (() => false);
	const ipcMainImpl = options.ipcMain;
	const appImpl = options.app;
	const dialogImpl = options.dialog;
	const clipboardImpl = options.clipboard;

	const ownedClipboardTempPaths = new Set<string>();
	const clipboardTempDir = createClipboardTempDir({ tmpdir: () => os.tmpdir(), join: path.join, mkdtemp });

	appImpl.on('will-quit', () => {
		removeOwnedClipboardTempFilesSync(ownedClipboardTempPaths, clipboardTempDir.dirs(), {
			unlinkSync,
			rmdirSync,
			resolve: path.resolve,
			sep: path.sep,
		});
	});

	void sweepClipboardTempFiles({ tmpdir: () => os.tmpdir(), join: path.join, readdir, stat, lstat, unlink, rmdir });

	ipcMainImpl.handle(IPC_CHANNELS.JOIN_CIRCLE, async (event, code: unknown, relayUrl?: unknown) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected join-circle from unauthorized sender');
			return;
		}
		if (typeof code !== 'string' || (relayUrl !== undefined && typeof relayUrl !== 'string')) {
			return;
		}
		await appState.joinCircle(code, relayUrl);
	});

	ipcMainImpl.handle(IPC_CHANNELS.LEAVE_CIRCLE, async (event, code: unknown) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected leave-circle from unauthorized sender');
			return;
		}
		if (typeof code !== 'string') {
			return;
		}
		await appState.leaveCircle(code);
	});

	ipcMainImpl.handle(IPC_CHANNELS.SEND_CHAT, async (event, code: unknown, text: unknown, to?: unknown) => {
		if (!isMainFrameSender(event) || !isAppWindowSender(event.sender)) {
			console.warn('[munkel] rejected send-chat from unauthorized sender');
			return { ok: false, error: 'Not allowed from this window' };
		}
		if (typeof code !== 'string' || typeof text !== 'string' || (to !== undefined && typeof to !== 'string')) {
			return { ok: false, error: 'Invalid arguments' };
		}
		const source = isNotchSender(event.sender) ? 'notch-reply' : 'gui';
		return appState.sendChat(code, text, to, source);
	});

	ipcMainImpl.handle(IPC_CHANNELS.SEND_IMAGES, async (event, code: unknown, paths: unknown, caption: unknown, to?: unknown) => {
		if (!isMainFrameSender(event) || !isImagePasteSender(event.sender)) {
			console.warn('[munkel] rejected send-images from unauthorized sender');
			return { ok: false, error: 'Not allowed from this window' };
		}
		if (
			typeof code !== 'string' ||
			!Array.isArray(paths) ||
			typeof caption !== 'string' ||
			(to !== undefined && typeof to !== 'string')
		) {
			return { ok: false, error: 'Invalid arguments' };
		}
		if (paths.some((p) => !isSafeLocalImagePath(p))) {
			return { ok: false, error: 'Invalid image path' };
		}
		const safePaths = paths as string[];
		const result = await appState.sendImages(code, safePaths, caption, to, 'gui');
		if (result.ok) {
			await cleanupClipboardTempPaths(safePaths, ownedClipboardTempPaths, {
				unlink,
				rootDirs: () => clipboardTempDir.dirs(),
				resolve: path.resolve,
				sep: path.sep,
			});
		}
		return result;
	});

	ipcMainImpl.handle(IPC_CHANNELS.UPDATE_PROFILE, async (event, displayName: unknown, avatar?: unknown) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected update-profile from unauthorized sender');
			return;
		}
		if (typeof displayName !== 'string') {
			console.warn('[munkel] rejected update-profile with non-string displayName');
			return;
		}
		if (avatar !== undefined && (typeof avatar !== 'string' || avatar.length > MAX_AVATAR_DATA_CHARS)) {
			console.warn('[munkel] rejected update-profile with invalid avatar');
			return;
		}
		const safeDisplayName = clampMessageText(displayName);
		appState.updateIdentity(avatar === undefined ? { displayName: safeDisplayName } : { displayName: safeDisplayName, avatar });
	});

	ipcMainImpl.handle(IPC_CHANNELS.SET_PRESENCE_STATUS, async (event, status: unknown) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected set-presence-status from unauthorized sender');
			return;
		}
		if (!isPresenceStatus(status)) {
			console.warn('[munkel] rejected set-presence-status with invalid status');
			return;
		}
		presenceMonitor.chooseStatus(status);
	});

	ipcMainImpl.handle(IPC_CHANNELS.SET_RELAY_URL, async (event, code: unknown, relayUrl: unknown) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected set-relay-url from unauthorized sender');
			return;
		}
		if (typeof code !== 'string' || typeof relayUrl !== 'string') {
			return;
		}
		await appState.setRelayUrl(code, relayUrl);
	});

	ipcMainImpl.handle(IPC_CHANNELS.GET_STATE, async (event) => {
		if (!isMainFrameSender(event) || !isAppWindowSender(event.sender)) {
			console.warn('[munkel] rejected get-state from unauthorized sender');
			throw new Error('Not allowed from this window');
		}
		return appState.getState();
	});

	ipcMainImpl.handle(IPC_CHANNELS.SELECT_IMAGES, async (event) => {
		if (!isMainFrameSender(event) || !isImagePasteSender(event.sender)) {
			console.warn('[munkel] rejected select-images from unauthorized sender');
			return undefined;
		}
		const result = await dialogImpl.showOpenDialog({
			properties: ['openFile', 'multiSelections'],
			filters: [
				{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'] },
				{ name: 'All files', extensions: ['*'] },
			],
		});
		return result.canceled ? undefined : result.filePaths;
	});

	ipcMainImpl.handle(IPC_CHANNELS.SAVE_CLIPBOARD_IMAGE, async (event) => {
		if (!isMainFrameSender(event) || !isImagePasteSender(event.sender)) {
			console.warn('[munkel] rejected save-clipboard-image from unauthorized sender');
			return null;
		}
		const tempPath = await saveClipboardImageToTemp(await clipboardImpl.readImage(), {
			ensureDir: clipboardTempDir.ensure,
			resetDir: clipboardTempDir.reset,
			join: path.join,
			writeFile: (file, data) => writeFile(file, data, { mode: 0o600 }),
		});
		if (tempPath) addOwnedClipboardTempPath(ownedClipboardTempPaths, tempPath);
		return tempPath;
	});

	ipcMainImpl.handle(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, async (event, filePath: unknown) => {
		if (!isMainFrameSender(event) || !isImagePasteSender(event.sender)) {
			console.warn('[munkel] rejected discard-clipboard-image from unauthorized sender');
			return false;
		}
		if (typeof filePath !== 'string') {
			return false;
		}
		return discardClipboardTempPath(filePath, ownedClipboardTempPaths, {
			unlink,
			rootDirs: () => clipboardTempDir.dirs(),
			resolve: path.resolve,
			sep: path.sep,
		});
	});

	ipcMainImpl.handle(IPC_CHANNELS.GITHUB_LOGOUT, async (event) => {
		if (!isMainFrameSender(event) || !isMenuSender(event.sender)) {
			console.warn('[munkel] rejected github-logout from unauthorized sender');
			return;
		}
		githubLoginService.logoutGitHub();
	});

	ipcMainImpl.handle(IPC_CHANNELS.FETCH_FULL_IMAGE, async (event, code: unknown, r2Key: unknown) => {
		if (!isMainFrameSender(event) || !isAppWindowSender(event.sender)) {
			console.warn('[munkel] rejected fetch-full-image from unauthorized sender');
			return { ok: false, error: 'Not allowed from this window' };
		}
		if (typeof code !== 'string' || typeof r2Key !== 'string') {
			return { ok: false, error: 'Invalid arguments' };
		}
		const result = await appState.fetchFullImage(code, r2Key);
		if (!result.ok) return result;
		return { ok: true, data: Buffer.from(result.data).toString('base64'), mime: result.mime };
	});
}
