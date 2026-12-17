import { contextBridge, ipcRenderer } from 'electron';
import type { IpcApi, PresenceStatus } from '../shared/types';
import { IPC_CHANNELS, PUSH_CHANNELS } from '../shared/ipc-channels';

function subscribe<T extends unknown[]>(
	channel: string,
	callback: (...args: T) => void,
): () => void {
	const handler = (_event: Electron.IpcRendererEvent, ...args: T) => callback(...args);
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
}

const api: IpcApi = {
	hideWindow: () => ipcRenderer.invoke(IPC_CHANNELS.HIDE_WINDOW),
	showPalette: () => ipcRenderer.invoke(IPC_CHANNELS.SHOW_PALETTE),
	quitApp: () => ipcRenderer.invoke(IPC_CHANNELS.QUIT_APP),

	joinCircle: (code, relayUrl) => ipcRenderer.invoke(IPC_CHANNELS.JOIN_CIRCLE, code, relayUrl),
	leaveCircle: (code) => ipcRenderer.invoke(IPC_CHANNELS.LEAVE_CIRCLE, code),
	sendChat: (code, text, to) => ipcRenderer.invoke(IPC_CHANNELS.SEND_CHAT, code, text, to),
	sendImages: (code, paths, caption, to) => ipcRenderer.invoke(IPC_CHANNELS.SEND_IMAGES, code, paths, caption, to),
	updateProfile: (displayName, avatar) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_PROFILE, displayName, avatar),
	setPresenceStatus: (status: PresenceStatus) => ipcRenderer.invoke(IPC_CHANNELS.SET_PRESENCE_STATUS, status),
	setRelayUrl: (code, relayUrl) => ipcRenderer.invoke(IPC_CHANNELS.SET_RELAY_URL, code, relayUrl),
	getState: () => ipcRenderer.invoke(IPC_CHANNELS.GET_STATE),
	startGitHubLogin: () => ipcRenderer.invoke(IPC_CHANNELS.START_GITHUB_LOGIN),
	cancelGitHubLogin: () => ipcRenderer.invoke(IPC_CHANNELS.CANCEL_GITHUB_LOGIN),
	githubLogout: () => ipcRenderer.invoke(IPC_CHANNELS.GITHUB_LOGOUT),

	selectImages: () => ipcRenderer.invoke(IPC_CHANNELS.SELECT_IMAGES),
	saveClipboardImage: () => ipcRenderer.invoke(IPC_CHANNELS.SAVE_CLIPBOARD_IMAGE),
	discardClipboardImage: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, filePath),

	checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.CHECK_FOR_UPDATES),
	installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.INSTALL_UPDATE),
	confirmInstallUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.CONFIRM_INSTALL_UPDATE),
	cancelInstallUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.CANCEL_INSTALL_UPDATE),

	getLaunchAtLogin: () => ipcRenderer.invoke(IPC_CHANNELS.GET_LAUNCH_AT_LOGIN),
	setLaunchAtLogin: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.SET_LAUNCH_AT_LOGIN, enabled),

	beginNotchReply: () => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_BEGIN_REPLY),
	endNotchReply: () => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_END_REPLY),
	notchSetInteractive: (interactive) => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_SET_INTERACTIVE, interactive),
	notchEmpty: () => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_EMPTY),
	notchResize: (contentHeight) => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_RESIZE, contentHeight),
	notchSetHoverCopyActive: (active) => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_SET_HOVER_COPY, active),
	notchSetPreviewActive: (active) => ipcRenderer.invoke(IPC_CHANNELS.NOTCH_SET_PREVIEW_ACTIVE, active),

	getAutoUpdateCheck: () => ipcRenderer.invoke(IPC_CHANNELS.GET_AUTO_UPDATE_CHECK),
	setAutoUpdateCheck: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.SET_AUTO_UPDATE_CHECK, enabled),

	getPaletteHotkey: () => ipcRenderer.invoke(IPC_CHANNELS.GET_PALETTE_HOTKEY),
	setPaletteHotkey: (accelerator) => ipcRenderer.invoke(IPC_CHANNELS.SET_PALETTE_HOTKEY, accelerator),

	getLastPaletteTarget: () => ipcRenderer.invoke(IPC_CHANNELS.GET_LAST_PALETTE_TARGET),
	setLastPaletteTarget: (target) => ipcRenderer.invoke(IPC_CHANNELS.SET_LAST_PALETTE_TARGET, target),
	onPaletteShow: (callback) => subscribe(PUSH_CHANNELS.PALETTE_SHOW, callback),
	onPaletteHide: (callback) => subscribe(PUSH_CHANNELS.PALETTE_HIDE, callback),

	isDev: () => ipcRenderer.invoke(IPC_CHANNELS.GET_IS_DEV),

	getAllowInScreenshots: () => ipcRenderer.invoke(IPC_CHANNELS.GET_ALLOW_IN_SCREENSHOTS),
	setAllowInScreenshots: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.SET_ALLOW_IN_SCREENSHOTS, enabled),

	getShowOwnMessages: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SHOW_OWN_MESSAGES),
	setShowOwnMessages: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.SET_SHOW_OWN_MESSAGES, enabled),

	getDisplays: () => ipcRenderer.invoke(IPC_CHANNELS.GET_DISPLAYS),
	getPreferredDisplay: () => ipcRenderer.invoke(IPC_CHANNELS.GET_PREFERRED_DISPLAY),
	setPreferredDisplay: (displayId) => ipcRenderer.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, displayId),

	showAbout: () => ipcRenderer.invoke(IPC_CHANNELS.SHOW_ABOUT),

	fetchFullImage: (code, r2Key) => ipcRenderer.invoke(IPC_CHANNELS.FETCH_FULL_IMAGE, code, r2Key),
	openExternalUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL_URL, url),

	onStateUpdate: (callback) => subscribe(PUSH_CHANNELS.STATE_UPDATE, callback),
	onGitHubLoginState: (callback) => subscribe(PUSH_CHANNELS.GITHUB_LOGIN_STATE, callback),
	onUpdateState: (callback) => subscribe(PUSH_CHANNELS.UPDATE_STATE, callback),
	onNotchMessage: (callback) => subscribe(PUSH_CHANNELS.NOTCH_MESSAGE, callback),
	onRelayError: (callback) => subscribe(PUSH_CHANNELS.RELAY_ERROR, callback),
	onNotchShow: (callback) => subscribe(PUSH_CHANNELS.NOTCH_SHOW, callback),
	onNotchHide: (callback) => subscribe(PUSH_CHANNELS.NOTCH_HIDE, callback),
	onNotchUpdate: (callback) => subscribe(PUSH_CHANNELS.NOTCH_UPDATE, callback),
	onNotchReopen: (callback) => subscribe(PUSH_CHANNELS.NOTCH_REOPEN, callback),
	onNotchCopyHovered: (callback) => subscribe(PUSH_CHANNELS.NOTCH_COPY_HOVERED, callback),
};

contextBridge.exposeInMainWorld('electronAPI', api);
