import {
	createContext,
	useContext,
	useState,
	useCallback,
	useEffect,
	useMemo,
	type ReactNode,
} from 'react';
import type {
	CircleState,
	DisplayInfo,
	GitHubLoginState,
	IdentityState,
	Member,
	PresenceStatus,
	SendResult,
	StateUpdate,
	UpdateState,
} from '../../shared/types';

interface AppState {
	identity: IdentityState | null;
	circles: CircleState[];
	githubLoginState: GitHubLoginState;
	updateState: UpdateState;
}

interface AppStore {
	state: AppState;
	relayError: string | null;
	clearRelayError: () => void;

	joinCircle: (code: string, relayUrl?: string) => Promise<void>;
	leaveCircle: (code: string) => Promise<void>;
	sendChat: (code: string, text: string, to?: string) => Promise<SendResult>;
	sendImages: (code: string, paths: string[], caption: string, to?: string) => Promise<SendResult>;
	selectImages: () => Promise<string[] | undefined>;
	updateProfile: (displayName: string, avatar?: string) => Promise<void>;
	setPresenceStatus: (status: PresenceStatus) => Promise<void>;
	setRelayUrl: (code: string, relayUrl: string) => Promise<void>;
	startGitHubLogin: () => Promise<void>;
	cancelGitHubLogin: () => Promise<void>;
	githubLogout: () => Promise<void>;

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
}

const AppContext = createContext<AppStore | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
	const [state, setState] = useState<AppState>({
		identity: null,
		circles: [],
		githubLoginState: { phase: 'idle' },
		updateState: { phase: 'idle' },
	});
	const [relayError, setRelayError] = useState<string | null>(null);

	const clearRelayError = useCallback(() => {
		setRelayError(null);
	}, []);

	const applyUpdate = useCallback((update: StateUpdate) => {
		setState((s) => ({
			...s,
			identity: update.identity,
			circles: update.circles,
		}));
	}, []);

	const setGitHubLoginState = useCallback((githubLoginState: GitHubLoginState) => {
		setState((s) => ({ ...s, githubLoginState }));
	}, []);

	const setUpdateState = useCallback((updateState: UpdateState) => {
		setState((s) => ({ ...s, updateState }));
	}, []);

	useEffect(() => {
		let mounted = true;

		window.electronAPI
			.getState()
			.then((update) => {
				if (mounted) applyUpdate(update);
				console.info('[startup] getState.done');
			})
			.catch((err) => console.error('[app-store] failed to load state', err));

		const removeStateUpdate = window.electronAPI.onStateUpdate((update) => {
			applyUpdate(update);
		});

		const removeGitHubLoginState = window.electronAPI.onGitHubLoginState((githubLoginState) => {
			setGitHubLoginState(githubLoginState);
		});

		const removeUpdateState = window.electronAPI.onUpdateState((updateState) => {
			setUpdateState(updateState);
		});

		const removeRelayError = window.electronAPI.onRelayError((message) => {
			if (mounted) setRelayError(message);
		});

		return () => {
			mounted = false;
			removeStateUpdate();
			removeGitHubLoginState();
			removeUpdateState();
			removeRelayError();
		};
	}, [applyUpdate, setGitHubLoginState, setUpdateState]);

	const joinCircle = useCallback(async (code: string, relayUrl?: string) => {
		await window.electronAPI.joinCircle(code, relayUrl);
	}, []);

	const leaveCircle = useCallback(async (code: string) => {
		await window.electronAPI.leaveCircle(code);
	}, []);

	const sendChat = useCallback(async (code: string, text: string, to?: string) => {
		return window.electronAPI.sendChat(code, text, to);
	}, []);

	const sendImages = useCallback(async (code: string, paths: string[], caption: string, to?: string) => {
		return window.electronAPI.sendImages(code, paths, caption, to);
	}, []);

	const selectImages = useCallback(async () => {
		return window.electronAPI.selectImages();
	}, []);

	const updateProfile = useCallback(async (displayName: string, avatar?: string) => {
		await window.electronAPI.updateProfile(displayName, avatar);
	}, []);

	const setPresenceStatus = useCallback(async (status: PresenceStatus) => {
		await window.electronAPI.setPresenceStatus(status);
	}, []);

	const setRelayUrl = useCallback(async (code: string, relayUrl: string) => {
		await window.electronAPI.setRelayUrl(code, relayUrl);
	}, []);

	const startGitHubLogin = useCallback(async () => {
		await window.electronAPI.startGitHubLogin();
	}, []);

	const cancelGitHubLogin = useCallback(async () => {
		await window.electronAPI.cancelGitHubLogin();
	}, []);

	const githubLogout = useCallback(async () => {
		await window.electronAPI.githubLogout();
	}, []);

	const checkForUpdates = useCallback(async () => {
		return window.electronAPI.checkForUpdates();
	}, []);

	const installUpdate = useCallback(async () => {
		return window.electronAPI.installUpdate();
	}, []);

	const confirmInstallUpdate = useCallback(async () => {
		return window.electronAPI.confirmInstallUpdate();
	}, []);

	const cancelInstallUpdate = useCallback(async () => {
		return window.electronAPI.cancelInstallUpdate();
	}, []);

	const getLaunchAtLogin = useCallback(async () => {
		return window.electronAPI.getLaunchAtLogin();
	}, []);

	const setLaunchAtLogin = useCallback(async (enabled: boolean) => {
		return window.electronAPI.setLaunchAtLogin(enabled);
	}, []);

	const getAutoUpdateCheck = useCallback(async () => {
		return window.electronAPI.getAutoUpdateCheck();
	}, []);

	const setAutoUpdateCheck = useCallback(async (enabled: boolean) => {
		return window.electronAPI.setAutoUpdateCheck(enabled);
	}, []);

	const getPaletteHotkey = useCallback(async () => {
		return window.electronAPI.getPaletteHotkey();
	}, []);

	const setPaletteHotkey = useCallback(async (accelerator: string) => {
		return window.electronAPI.setPaletteHotkey(accelerator);
	}, []);

	const isDev = useCallback(async () => {
		return window.electronAPI.isDev();
	}, []);

	const getAllowInScreenshots = useCallback(async () => {
		return window.electronAPI.getAllowInScreenshots();
	}, []);

	const setAllowInScreenshots = useCallback(async (enabled: boolean) => {
		return window.electronAPI.setAllowInScreenshots(enabled);
	}, []);

	const getShowOwnMessages = useCallback(async () => {
		return window.electronAPI.getShowOwnMessages();
	}, []);

	const setShowOwnMessages = useCallback(async (enabled: boolean) => {
		return window.electronAPI.setShowOwnMessages(enabled);
	}, []);

	const getDisplays = useCallback(async () => {
		return window.electronAPI.getDisplays();
	}, []);

	const getPreferredDisplay = useCallback(async () => {
		return window.electronAPI.getPreferredDisplay();
	}, []);

	const setPreferredDisplay = useCallback(async (displayId: number | null) => {
		return window.electronAPI.setPreferredDisplay(displayId);
	}, []);

	const showAbout = useCallback(async () => {
		return window.electronAPI.showAbout();
	}, []);

	const store = useMemo<AppStore>(
		() => ({
			state,
			relayError,
			clearRelayError,
			joinCircle,
			leaveCircle,
			sendChat,
			sendImages,
			selectImages,
			updateProfile,
			setPresenceStatus,
			setRelayUrl,
			startGitHubLogin,
			cancelGitHubLogin,
			githubLogout,
			checkForUpdates,
			installUpdate,
			confirmInstallUpdate,
			cancelInstallUpdate,
			getLaunchAtLogin,
			setLaunchAtLogin,
			getAutoUpdateCheck,
			setAutoUpdateCheck,
			getPaletteHotkey,
			setPaletteHotkey,
			isDev,
			getAllowInScreenshots,
			setAllowInScreenshots,
			getShowOwnMessages,
			setShowOwnMessages,
			getDisplays,
			getPreferredDisplay,
			setPreferredDisplay,
			showAbout,
		}),
		[
			state,
			relayError,
			clearRelayError,
			joinCircle,
			leaveCircle,
			sendChat,
			sendImages,
			selectImages,
			updateProfile,
			setPresenceStatus,
			setRelayUrl,
			startGitHubLogin,
			cancelGitHubLogin,
			githubLogout,
			checkForUpdates,
			installUpdate,
			confirmInstallUpdate,
			cancelInstallUpdate,
			getLaunchAtLogin,
			setLaunchAtLogin,
			getAutoUpdateCheck,
			setAutoUpdateCheck,
			getPaletteHotkey,
			setPaletteHotkey,
			isDev,
			getAllowInScreenshots,
			setAllowInScreenshots,
			getShowOwnMessages,
			setShowOwnMessages,
			getDisplays,
			getPreferredDisplay,
			setPreferredDisplay,
			showAbout,
		],
	);

	return <AppContext.Provider value={store}>{children}</AppContext.Provider>;
}

export function useAppStore(): AppStore {
	const ctx = useContext(AppContext);
	if (!ctx) {
		throw new Error('useAppStore must be used inside <AppProvider>');
	}
	return ctx;
}

export type { CircleState, Member, IdentityState };
