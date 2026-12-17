import type { PresenceStatus } from '@munkel/shared-wire/payload';
import type { SendResult } from './send-result';

export type { PresenceStatus, SendResult };

export type SendSource = 'gui' | 'notch-reply' | 'cli';

export interface DisplayInfo {
	id: number;
	label: string;
	isPrimary: boolean;
}

export interface LastPaletteTarget {
	channel: string | null;
	member: string | null;
}

export interface Member {
	memberId: string;
	displayName?: string;
	avatar?: string;
	avatarURL?: string;
	joinedAt: string;
	status?: PresenceStatus;
}

export interface CircleState {
	code: string;
	groupId: string;
	isConnected: boolean;
	members: Member[];
	relayUrl: string;
}

export interface IdentityState {
	memberId: string;
	displayName: string;
	avatar?: string;
	avatarURL?: string;
	githubLogin?: string;
	presenceStatus: PresenceStatus;
	effectiveStatus: PresenceStatus;
}

export interface StateUpdate {
	identity: IdentityState;
	circles: CircleState[];
}

export type GitHubLoginPhase = 'idle' | 'requesting' | 'awaiting' | 'fetching' | 'failed';

export interface GitHubLoginState {
	phase: GitHubLoginPhase;
	userCode?: string;
	error?: string;
}

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'confirm' | 'error';

export interface UpdateState {
	phase: UpdatePhase;
	version?: string;
	progress?: number;
	error?: string;
}

export interface IncomingImage {
	id: string;
	thumb: string;
	width: number;
	height: number;
	mime?: string;
}

export interface NotchMessage {
	sender: string;
	senderMemberId?: string;
	recipientMemberId?: string;
	text: string;
	isDirect: boolean;
	group: string;
	groupColor: string;
	receivedAt: string;
	sentAt?: string;
	images?: IncomingImage[];
	silent?: boolean;
	isOwn?: boolean;
}

export interface IpcApi {
	hideWindow: () => Promise<void>;
	showPalette: () => Promise<void>;
	quitApp: () => Promise<void>;
	onPaletteShow: (callback: () => void) => () => void;
	onPaletteHide: (callback: () => void) => () => void;
	getLastPaletteTarget: () => Promise<LastPaletteTarget>;
	setLastPaletteTarget: (target: LastPaletteTarget) => Promise<void>;

	joinCircle: (code: string, relayUrl?: string) => Promise<void>;
	leaveCircle: (code: string) => Promise<void>;
	sendChat: (code: string, text: string, to?: string) => Promise<SendResult>;
	sendImages: (code: string, paths: string[], caption: string, to?: string) => Promise<SendResult>;
	updateProfile: (displayName: string, avatar?: string) => Promise<void>;
	setPresenceStatus: (status: PresenceStatus) => Promise<void>;
	setRelayUrl: (code: string, relayUrl: string) => Promise<void>;
	getState: () => Promise<StateUpdate>;
	startGitHubLogin: () => Promise<void>;
	cancelGitHubLogin: () => Promise<void>;
	githubLogout: () => Promise<void>;

	selectImages: () => Promise<string[] | undefined>;
	saveClipboardImage: () => Promise<string | null>;
	discardClipboardImage: (filePath: string) => Promise<boolean>;

	beginNotchReply: () => Promise<void>;
	endNotchReply: () => Promise<void>;
	notchSetInteractive: (interactive: boolean) => Promise<void>;
	notchEmpty: () => Promise<void>;
	notchResize: (contentHeight: number) => Promise<void>;
	notchSetHoverCopyActive: (active: boolean) => Promise<boolean>;

	notchSetPreviewActive: (active: boolean) => Promise<void>;

	fetchFullImage: (
		code: string,
		r2Key: string,
	) => Promise<
		| { ok: true; data: string; mime: string }
		| { ok: false; error: string }
	>;
	openExternalUrl: (url: string) => Promise<boolean>;

	checkForUpdates: () => Promise<{ ok: boolean }>;
	installUpdate: () => Promise<{ ok: boolean }>;
	confirmInstallUpdate: () => Promise<{ ok: boolean }>;
	cancelInstallUpdate: () => Promise<{ ok: boolean }>;

	getLaunchAtLogin: () => Promise<boolean>;
	setLaunchAtLogin: (enabled: boolean) => Promise<boolean>;

	getAutoUpdateCheck: () => Promise<boolean>;
	setAutoUpdateCheck: (enabled: boolean) => Promise<boolean>;

	getPaletteHotkey: () => Promise<string | null>;
	setPaletteHotkey: (
		accelerator: string,
	) => Promise<{ ok: boolean; accelerator: string | null; error?: string }>;

	isDev: () => Promise<boolean>;

	getAllowInScreenshots: () => Promise<boolean>;
	setAllowInScreenshots: (enabled: boolean) => Promise<boolean>;

	getShowOwnMessages: () => Promise<boolean>;
	setShowOwnMessages: (enabled: boolean) => Promise<boolean>;

	getDisplays: () => Promise<DisplayInfo[]>;
	getPreferredDisplay: () => Promise<number | null>;
	setPreferredDisplay: (displayId: number | null) => Promise<boolean>;

	showAbout: () => Promise<void>;

	onStateUpdate: (callback: (update: StateUpdate) => void) => () => void;
	onGitHubLoginState: (callback: (state: GitHubLoginState) => void) => () => void;
	onUpdateState: (callback: (state: UpdateState) => void) => () => void;
	onNotchMessage: (callback: (message: NotchMessage) => void) => () => void;
	onRelayError: (callback: (message: string) => void) => () => void;
	onNotchShow: (callback: () => void) => () => void;
	onNotchHide: (callback: () => void) => () => void;
	onNotchUpdate: (callback: (data: NotchMessage) => void) => () => void;
	onNotchReopen: (callback: () => void) => () => void;
	onNotchCopyHovered: (callback: () => void) => () => void;
}

declare global {
	interface Window {
		electronAPI: IpcApi;
	}
}
