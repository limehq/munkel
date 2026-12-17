import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/app-store';
import { Avatar } from './Avatar';
import { getCircleColor } from '../../shared/group-color';
import { clipboardEventHasImage, pasteClipboardImage } from '../lib/clipboard-image';
import { acceleratorFromKeyboardEvent } from '../lib/hotkey-recorder';
import { generateWordCode } from '../lib/word-codes';
import { DEFAULT_PALETTE_HOTKEY, formatAcceleratorLabel } from '../../shared/accelerator';
import { MAX_MESSAGE_CHARS, clampMessageText } from '@munkel/shared-wire/message-limits';
import { MAX_IMAGES_PER_MESSAGE } from '@munkel/shared-wire/wire-constants';
import { formatSkippedImages } from '../../shared/send-result';
import { memberLabel } from '../../shared/member-label';
import type { CircleState, DisplayInfo, GitHubLoginState, IdentityState, Member, PresenceStatus, UpdateState } from '../../shared/types';

export const CODE_COPY_FEEDBACK_MS = 1_500;

function formatIpcError(err: unknown, fallback: string): string {
	if (!(err instanceof Error)) return fallback;
	const stripped = err.message
		.replace(/^(?:Error invoking remote method '[^']+':\s*)+(?:Error:\s*)?/, '')
		.trim();
	return stripped || fallback;
}

export default function MenuWindow() {
	const {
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
	} = useAppStore();

	const [joinCode, setJoinCode] = useState('');
	const [joinRelay, setJoinRelay] = useState('');
	const [joinError, setJoinError] = useState<string | null>(null);
	const [joining, setJoining] = useState(false);
	const [leaveError, setLeaveError] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [confirmingLeave, setConfirmingLeave] = useState<string | null>(null);
	const [displayName, setDisplayName] = useState(state.identity?.displayName ?? '');
	const displayNameRef = useRef(displayName);
	const displayNameFocusedRef = useRef(false);
	const [messages, setMessages] = useState<Record<string, string>>({});
	const [recipients, setRecipients] = useState<Record<string, string>>({});
	const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
	const [imageAttachments, setImageAttachments] = useState<Record<string, string[]>>({});
	const channelComposeEpochRef = useRef<Record<string, number>>({});
	const sendingCirclesRef = useRef(new Set<string>());
	const lastSavedNameRef = useRef(state.identity?.displayName ?? '');
	const inFlightNameRef = useRef<string | null>(null);
	const nameSaveGenerationRef = useRef(0);
	const nameSaveErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [nameSaveFailed, setNameSaveFailed] = useState(false);
	const [launchAtLogin, setLaunchAtLoginState] = useState(false);
	const launchToggleInFlightRef = useRef(false);
	const [autoUpdateCheck, setAutoUpdateCheckState] = useState(true);
	const autoUpdateToggleInFlightRef = useRef(false);
	const [isDevBuild, setIsDevBuild] = useState(false);
	const [allowInScreenshots, setAllowInScreenshotsState] = useState(false);
	const allowInScreenshotsToggleInFlightRef = useRef(false);
	const [showOwnMessages, setShowOwnMessagesState] = useState(true);
	const showOwnMessagesToggleInFlightRef = useRef(false);
	const [displays, setDisplays] = useState<DisplayInfo[]>([]);
	const [preferredDisplayId, setPreferredDisplayIdState] = useState<number | null>(null);
	const preferredDisplayInFlightRef = useRef(false);

	const [paletteHotkey, setPaletteHotkeyState] = useState<string | null>(DEFAULT_PALETTE_HOTKEY);
	const [hotkeyRecording, setHotkeyRecording] = useState(false);
	const hotkeySaveInFlightRef = useRef(false);
	const [hotkeySaveError, setHotkeySaveError] = useState<string | null>(null);
	const hotkeyErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		let mounted = true;
		void getPaletteHotkey().then((accelerator) => {
			if (mounted) setPaletteHotkeyState(accelerator);
		});
		return () => {
			mounted = false;
		};
	}, [getPaletteHotkey]);

	useEffect(() => {
		return () => {
			if (hotkeyErrorTimeoutRef.current) clearTimeout(hotkeyErrorTimeoutRef.current);
		};
	}, []);

	function clearHotkeyError() {
		if (hotkeyErrorTimeoutRef.current) {
			clearTimeout(hotkeyErrorTimeoutRef.current);
			hotkeyErrorTimeoutRef.current = null;
		}
		setHotkeySaveError(null);
	}

	async function commitPaletteHotkey(accelerator: string) {
		if (hotkeySaveInFlightRef.current) return;
		if (accelerator === paletteHotkey) {
			setHotkeyRecording(false);
			return;
		}
		hotkeySaveInFlightRef.current = true;
		clearHotkeyError();
		try {
			const result = await setPaletteHotkey(accelerator);
			setPaletteHotkeyState(result.accelerator);
			if (!result.ok) {
				setHotkeySaveError(
					result.error === 'invalid-accelerator'
						? 'Invalid shortcut — hold Ctrl, Alt, or Win plus a key'
						: result.error === 'rollback-failed'
							? 'Shortcut could not be bound — record a new combination (or restart the app)'
							: 'Shortcut already in use by another app — try a different combo',
				);
				hotkeyErrorTimeoutRef.current = setTimeout(() => {
					setHotkeySaveError(null);
					hotkeyErrorTimeoutRef.current = null;
				}, 4000);
			}
		} finally {
			hotkeySaveInFlightRef.current = false;
			setHotkeyRecording(false);
		}
	}

	function handleHotkeyRecorderKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation?.();
			e.currentTarget.blur();
			return;
		}
		if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
			return;
		}
		e.preventDefault();
		if (hotkeySaveInFlightRef.current) return;
		const accelerator = acceleratorFromKeyboardEvent(e);
		if (!accelerator) return;
		void commitPaletteHotkey(accelerator);
	}

	useEffect(() => {
		let mounted = true;
		void getLaunchAtLogin().then((enabled) => {
			if (mounted) setLaunchAtLoginState(enabled);
		});
		return () => {
			mounted = false;
		};
	}, [getLaunchAtLogin]);

	useEffect(() => {
		let mounted = true;
		void getAutoUpdateCheck().then((enabled) => {
			if (mounted) setAutoUpdateCheckState(enabled);
		});
		return () => {
			mounted = false;
		};
	}, [getAutoUpdateCheck]);

	useEffect(() => {
		let mounted = true;
		void isDev().then((dev) => {
			if (mounted) setIsDevBuild(dev);
		});
		return () => {
			mounted = false;
		};
	}, [isDev]);

	useEffect(() => {
		if (!isDevBuild) return;
		let mounted = true;
		void getAllowInScreenshots().then((enabled) => {
			if (mounted) setAllowInScreenshotsState(enabled);
		});
		return () => {
			mounted = false;
		};
	}, [isDevBuild, getAllowInScreenshots]);

	useEffect(() => {
		let mounted = true;
		void getShowOwnMessages().then((enabled) => {
			if (mounted) setShowOwnMessagesState(enabled);
		});
		return () => {
			mounted = false;
		};
	}, [getShowOwnMessages]);

	useEffect(() => {
		let mounted = true;
		void getDisplays().then((list) => {
			if (mounted) setDisplays(list);
		});
		void getPreferredDisplay().then((id) => {
			if (mounted) setPreferredDisplayIdState(id);
		});
		return () => {
			mounted = false;
		};
	}, [getDisplays, getPreferredDisplay, settingsOpen]);

	async function handleToggleLaunchAtLogin() {
		if (launchToggleInFlightRef.current) return;
		launchToggleInFlightRef.current = true;
		const next = !launchAtLogin;
		setLaunchAtLoginState(next);
		try {
			const ok = await setLaunchAtLogin(next);
			if (!ok) setLaunchAtLoginState(!next);
		} finally {
			launchToggleInFlightRef.current = false;
		}
	}

	async function handleToggleAutoUpdateCheck() {
		if (autoUpdateToggleInFlightRef.current) return;
		autoUpdateToggleInFlightRef.current = true;
		const next = !autoUpdateCheck;
		setAutoUpdateCheckState(next);
		try {
			const ok = await setAutoUpdateCheck(next);
			if (!ok) setAutoUpdateCheckState(!next);
		} finally {
			autoUpdateToggleInFlightRef.current = false;
		}
	}

	async function handleToggleAllowInScreenshots() {
		if (allowInScreenshotsToggleInFlightRef.current) return;
		allowInScreenshotsToggleInFlightRef.current = true;
		const next = !allowInScreenshots;
		setAllowInScreenshotsState(next);
		try {
			const ok = await setAllowInScreenshots(next);
			if (!ok) setAllowInScreenshotsState(!next);
		} finally {
			allowInScreenshotsToggleInFlightRef.current = false;
		}
	}

	async function handleToggleShowOwnMessages() {
		if (showOwnMessagesToggleInFlightRef.current) return;
		showOwnMessagesToggleInFlightRef.current = true;
		const next = !showOwnMessages;
		setShowOwnMessagesState(next);
		try {
			const ok = await setShowOwnMessages(next);
			if (!ok) setShowOwnMessagesState(!next);
		} finally {
			showOwnMessagesToggleInFlightRef.current = false;
		}
	}

	async function handleSelectPreferredDisplay(displayId: number | null) {
		if (preferredDisplayInFlightRef.current || displayId === preferredDisplayId) return;
		preferredDisplayInFlightRef.current = true;
		const prev = preferredDisplayId;
		setPreferredDisplayIdState(displayId);
		try {
			const ok = await setPreferredDisplay(displayId);
			if (!ok) setPreferredDisplayIdState(prev);
		} catch {
			setPreferredDisplayIdState(prev);
		} finally {
			preferredDisplayInFlightRef.current = false;
		}
	}

	useEffect(() => {
		if (!state.identity) return;
		const incoming = state.identity.displayName;
		const isDirty =
			displayNameRef.current !== lastSavedNameRef.current &&
			displayNameRef.current.trim() !== lastSavedNameRef.current;
		lastSavedNameRef.current = incoming;
		if (!displayNameFocusedRef.current && !isDirty) {
			displayNameRef.current = incoming;
			setDisplayName(incoming);
		}
	}, [state.identity?.displayName]);

	useEffect(() => {
		if (confirmingLeave && !state.circles.some((c) => c.code === confirmingLeave)) {
			setConfirmingLeave(null);
		}
	}, [state.circles, confirmingLeave]);

	useEffect(() => {
		return () => {
			if (nameSaveErrorTimeoutRef.current) {
				clearTimeout(nameSaveErrorTimeoutRef.current);
			}
		};
	}, []);

	function rollCode() {
		setJoinCode(generateWordCode());
		if (joinError) setJoinError(null);
	}

	async function handleJoin(e?: React.FormEvent) {
		e?.preventDefault();
		const code = joinCode.trim();
		if (!code || joining) return;
		setJoining(true);
		setJoinError(null);
		try {
			await joinCircle(code, joinRelay.trim() || undefined);
			setJoinCode('');
			setJoinRelay('');
		} catch (err) {
			setJoinError(formatIpcError(err, 'Failed to join channel.'));
		} finally {
			setJoining(false);
		}
	}

	function bumpChannelComposeEpoch(code: string): number {
		const next = (channelComposeEpochRef.current[code] ?? 0) + 1;
		channelComposeEpochRef.current[code] = next;
		return next;
	}

	async function handleLeave(code: string) {
		setLeaveError(null);
		bumpChannelComposeEpoch(code);
		try {
			await leaveCircle(code);
			const pathsToDiscard = imageAttachments[code] ?? [];
			for (const imgPath of pathsToDiscard) {
				void window.electronAPI?.discardClipboardImage?.(imgPath);
			}
			if (pathsToDiscard.length > 0) {
				setImageAttachments((prev) => {
					const next = { ...prev };
					delete next[code];
					return next;
				});
			}
		} catch (err) {
			setLeaveError(formatIpcError(err, 'Failed to leave channel.'));
		}
	}

	async function handleSend(code: string) {
		if (sendingCirclesRef.current.has(code)) return;
		const text = messages[code]?.trim() ?? '';
		const images = imageAttachments[code] ?? [];
		if (!text && images.length === 0) return;
		const to = recipients[code] || undefined;
		sendingCirclesRef.current.add(code);
		try {
			if (images.length > 0) {
				const result = await sendImages(code, images, text, to);
				if (result.ok) {
					bumpChannelComposeEpoch(code);
					setMessages((prev) => ({ ...prev, [code]: '' }));
					setImageAttachments((prev) => ({ ...prev, [code]: [] }));
					setSendErrors((prev) => ({
						...prev,
						[code]: result.skipped?.length ? formatSkippedImages(result.skipped) : '',
					}));
				} else {
					setSendErrors((prev) => ({
						...prev,
						[code]: result.error ?? 'Channel offline — message not sent.',
					}));
				}
			} else {
				const result = await sendChat(code, text, to);
				if (result.ok) {
					bumpChannelComposeEpoch(code);
					setMessages((prev) => ({ ...prev, [code]: '' }));
					setImageAttachments((prev) => ({ ...prev, [code]: [] }));
					setSendErrors((prev) => ({ ...prev, [code]: '' }));
				} else {
					setSendErrors((prev) => ({
						...prev,
						[code]: result.error ?? 'Channel offline — message not sent.',
					}));
				}
			}
		} finally {
			sendingCirclesRef.current.delete(code);
		}
	}

	async function handleAttachImages(code: string) {
		try {
			const paths = await selectImages();
			if (paths && paths.length > 0) {
				setImageAttachments((prev) => ({
					...prev,
					[code]: [...(prev[code] ?? []), ...paths].slice(0, MAX_IMAGES_PER_MESSAGE),
				}));
			}
		} catch (err) {
			console.error('[menu] select images failed', err);
		}
	}

	function handleRemoveImage(code: string, index: number) {
		const targetPath = (imageAttachments[code] ?? [])[index];
		if (targetPath) {
			void window.electronAPI.discardClipboardImage(targetPath);
		}
		setImageAttachments((prev) => ({
			...prev,
			[code]: (prev[code] ?? []).filter((_, i) => i !== index),
		}));
	}

	async function handleMessagePaste(code: string, e: React.ClipboardEvent<HTMLInputElement>) {
		const current = imageAttachments[code] ?? [];
		if (!clipboardEventHasImage(e) || current.length >= MAX_IMAGES_PER_MESSAGE) return;
		if (sendingCirclesRef.current.has(code)) return;
		const fallbackText = e.clipboardData?.getData('text/plain') ?? '';
		const selStart = e.currentTarget?.selectionStart ?? null;
		const selEnd = e.currentTarget?.selectionEnd ?? selStart;
		const epoch = channelComposeEpochRef.current[code] ?? 0;
		e.preventDefault();
		const path = await pasteClipboardImage();
		if (path) {
			if ((channelComposeEpochRef.current[code] ?? 0) !== epoch) {
				void window.electronAPI?.discardClipboardImage?.(path);
				return;
			}
			setImageAttachments((prev) => ({
				...prev,
				[code]: [...(prev[code] ?? []), path].slice(0, MAX_IMAGES_PER_MESSAGE),
			}));
		} else if (fallbackText) {
			setMessages((prev) => {
				const existing = prev[code] ?? '';
				const next =
					selStart === null
						? existing + fallbackText
						: existing.slice(0, selStart) + fallbackText + existing.slice(selEnd ?? selStart);
				return { ...prev, [code]: clampMessageText(next) };
			});
		}
	}

	function clearNameSaveError() {
		if (nameSaveErrorTimeoutRef.current) {
			clearTimeout(nameSaveErrorTimeoutRef.current);
			nameSaveErrorTimeoutRef.current = null;
		}
		setNameSaveFailed(false);
	}

	function updateName() {
		const name = displayName.trim();
		if (!name || name === lastSavedNameRef.current || name === inFlightNameRef.current) return;

		const generation = ++nameSaveGenerationRef.current;
		inFlightNameRef.current = name;

		clearNameSaveError();

		void updateProfile(name).then(
			() => {
				if (nameSaveGenerationRef.current !== generation) return;
				lastSavedNameRef.current = name;
				inFlightNameRef.current = null;
				clearNameSaveError();
			},
			() => {
				if (nameSaveGenerationRef.current !== generation) return;
				inFlightNameRef.current = null;
				setNameSaveFailed(true);
				nameSaveErrorTimeoutRef.current = setTimeout(() => {
					setNameSaveFailed(false);
					nameSaveErrorTimeoutRef.current = null;
				}, 4000);
			},
		);
	}

	function commitNameOnEnter(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		updateName();
		e.currentTarget.blur();
	}

	return (
		<div
			className="menu-window glass"
			onClick={() => setSettingsOpen(false)}
			onKeyDown={(e) => {
				if (e.key === 'Escape') setSettingsOpen(false);
			}}
		>
			<div className="menu-header">
				<div className="menu-title">
					<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
						<path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" opacity="0.5" />
						<path d="M6 5h14c1.1 0 2 .9 2 2v10c0 1.1-.9 2-2 2h-2l-4 3v-3H6c-1.1 0-2-.9-2-2V7c0-1.1.9-2 2-2z" />
					</svg>
					Munkel
				</div>
				<div className="settings-wrapper">
					<button
						className="icon-button"
						onClick={(e) => {
							e.stopPropagation();
							setSettingsOpen((s) => !s);
						}}
						title="Settings"
					>
						⚙
					</button>
					{settingsOpen && (
						<div className="settings-popover glass" onClick={(e) => e.stopPropagation()}>
							<StatusSection
								identity={state.identity}
								onSetPresenceStatus={setPresenceStatus}
							/>
							<div className="popover-divider" />
							<label className="caption" style={{ display: 'block', marginBottom: 4 }}>
								Display name
							</label>
							<input
								className="frosted-field"
								data-testid="display-name-input"
								value={displayName}
								onFocus={() => {
									displayNameFocusedRef.current = true;
								}}
								onChange={(e) => {
									displayNameRef.current = e.target.value;
									setDisplayName(e.target.value);
								}}
								onBlur={() => {
									displayNameFocusedRef.current = false;
									updateName();
								}}
								onKeyDown={commitNameOnEnter}
								placeholder="Your name"
							/>
							{nameSaveFailed && (
								<p className="name-save-error" data-testid="display-name-error">
									Saving failed — press Enter to retry
								</p>
							)}
							<div className="popover-divider" />
							<label className="launch-at-login-row" data-testid="launch-at-login-row">
								<input
									type="checkbox"
									data-testid="launch-at-login-checkbox"
									checked={launchAtLogin}
									onChange={handleToggleLaunchAtLogin}
								/>
								Launch at login
							</label>
							<label className="launch-at-login-row" data-testid="show-own-messages-row">
								<input
									type="checkbox"
									data-testid="show-own-messages-checkbox"
									checked={showOwnMessages}
									onChange={handleToggleShowOwnMessages}
								/>
								Show sent messages in notch
							</label>
							{isDevBuild && (
								<>
									<div className="popover-divider" />
									<label className="launch-at-login-row" data-testid="allow-in-screenshots-row">
										<input
											type="checkbox"
											data-testid="allow-in-screenshots-checkbox"
											checked={allowInScreenshots}
											onChange={handleToggleAllowInScreenshots}
										/>
										Allow in screenshots
									</label>
								</>
							)}
							<div className="popover-divider" />
							<label className="launch-at-login-row" data-testid="auto-update-check-row">
								<input
									type="checkbox"
									data-testid="auto-update-check-checkbox"
									checked={autoUpdateCheck}
									onChange={handleToggleAutoUpdateCheck}
								/>
								Check Automatically
							</label>
							<div className="popover-divider" />
							<label className="caption" style={{ display: 'block', marginBottom: 4 }}>
								Preferred display
							</label>
							<div
								className="display-picker"
								role="radiogroup"
								aria-label="Preferred display"
								data-testid="preferred-display-picker"
							>
								<button
									type="button"
									role="radio"
									aria-checked={preferredDisplayId === null}
									className={`display-option${preferredDisplayId === null ? ' display-option-active' : ''}`}
									data-testid="preferred-display-auto"
									onClick={() => void handleSelectPreferredDisplay(null)}
								>
									Auto (Primary)
								</button>
								{displays.map((d) => {
									const selected = preferredDisplayId === d.id;
									return (
										<button
											key={d.id}
											type="button"
											role="radio"
											aria-checked={selected}
											className={`display-option${selected ? ' display-option-active' : ''}`}
											data-testid={`preferred-display-${d.id}`}
											onClick={() => void handleSelectPreferredDisplay(d.id)}
										>
											{d.label}
										</button>
									);
								})}
							</div>
							<div className="popover-divider" />
							<label className="caption" style={{ display: 'block', marginBottom: 4 }}>
								Palette hotkey
							</label>
							<div className="hotkey-recorder-row">
								<button
									type="button"
									className="frosted-field hotkey-recorder"
									data-testid="palette-hotkey-recorder"
									onFocus={() => setHotkeyRecording(true)}
									onBlur={() => setHotkeyRecording(false)}
									onKeyDown={handleHotkeyRecorderKeyDown}
								>
									{hotkeyRecording
									? 'Press a key combo…'
									: paletteHotkey
										? formatAcceleratorLabel(paletteHotkey)
										: 'Not bound — press to record'}
								</button>
								<button
									type="button"
									className="icon-button"
									data-testid="palette-hotkey-reset"
									title="Reset to default"
									disabled={paletteHotkey === DEFAULT_PALETTE_HOTKEY}
									onClick={() => void commitPaletteHotkey(DEFAULT_PALETTE_HOTKEY)}
								>
									↺
								</button>
							</div>
							{hotkeySaveError && (
								<p className="name-save-error" data-testid="palette-hotkey-error">
									{hotkeySaveError}
								</p>
							)}
							<div className="popover-divider" />
							<button onClick={() => window.electronAPI.showPalette()}>Quick send…</button>
							<div className="popover-divider" />
							<button onClick={() => void checkForUpdates()}>Check for Updates…</button>
							<div className="popover-divider" />
							<button data-testid="about-munkel-button" onClick={() => void showAbout()}>
								About Munkel
							</button>
							<div className="popover-divider" />
							<button onClick={() => window.electronAPI.quitApp()}>Quit</button>
						</div>
					)}
				</div>
			</div>

			{relayError && (
				<div className="relay-error-banner" data-testid="relay-error-banner" role="alert">
					<span className="relay-error-text">{relayError}</span>
					<button
						type="button"
						className="icon-button"
						data-testid="relay-error-dismiss"
						aria-label="Dismiss relay error"
						title="Dismiss"
						onClick={clearRelayError}
					>
						×
					</button>
				</div>
			)}

			<UpdateStatus
				state={state.updateState}
				onCheck={() => void checkForUpdates()}
				onInstall={() => void installUpdate()}
				onConfirmInstall={() => void confirmInstallUpdate()}
				onCancelInstall={() => void cancelInstallUpdate()}
			/>

			{state.circles.length === 0 && (
				<p className="hint">No channels yet. Create one or join with a code.</p>
			)}

			{leaveError && (
				<p className="compose-error" data-testid="leave-error">
					{leaveError}
				</p>
			)}

			<div className="circle-list">
				{state.circles.map((circle, i) => (
					<CircleSection
						key={circle.code}
						circle={circle}
						selfMemberId={state.identity?.memberId}
						colorIndex={i}
						message={messages[circle.code] ?? ''}
						recipient={recipients[circle.code] ?? ''}
						sendError={sendErrors[circle.code] ?? ''}
						imagePaths={imageAttachments[circle.code] ?? []}
						onMessageChange={(text) => {
							setMessages((prev) => ({ ...prev, [circle.code]: clampMessageText(text) }))
							if (sendErrors[circle.code]) {
								setSendErrors((prev) => ({ ...prev, [circle.code]: '' }))
							}
						}}
						onRecipientChange={(to) =>
							setRecipients((prev) => ({ ...prev, [circle.code]: to }))
						}
						onSend={() => handleSend(circle.code)}
						onLeave={() => {
							setLeaveError(null);
							setConfirmingLeave(circle.code);
						}}
						onAttachImages={() => void handleAttachImages(circle.code)}
						onRemoveImage={(index) => handleRemoveImage(circle.code, index)}
						onPaste={(e) => void handleMessagePaste(circle.code, e)}
					/>
				))}
			</div>

			<div className="divider" />

			<form className="join-area" onSubmit={handleJoin}>
				<div className="join-row">
					<input
						className="frosted-field"
						placeholder="Your channel"
						value={joinCode}
						onChange={(e) => {
							setJoinCode(e.target.value);
							if (joinError) setJoinError(null);
						}}
					/>
					<button
						type="button"
						className="icon-button"
						title="Roll a random code"
						onClick={rollCode}
					>
						🎲
					</button>
					<button type="submit" className="button-primary" disabled={!joinCode.trim() || joining}>
						Join
					</button>
				</div>
				<input
					className="frosted-field"
					style={{ marginTop: 8, width: '100%' }}
					placeholder="Relay URL (optional, defaults to dev relay)"
					value={joinRelay}
					onChange={(e) => {
						setJoinRelay(e.target.value);
						if (joinError) setJoinError(null);
					}}
				/>
				{joinError && (
					<p className="compose-error join-error" data-testid="join-error">
						{joinError}
					</p>
				)}
				<p className="caption">If the channel doesn&apos;t exist yet, it&apos;s created.</p>
			</form>

			<div className="divider" />

			<div className="hotkey-row">
				<span className="hotkey-icon">➤</span>
				<span>Quick send</span>
				<span className="hotkey">{paletteHotkey ? formatAcceleratorLabel(paletteHotkey) : 'Not bound'}</span>
			</div>

			<div className="divider" />

			<div className="github-column">
				<GitHubSection
					identity={state.identity}
					loginState={state.githubLoginState}
					onStart={() => void startGitHubLogin()}
					onCancel={() => void cancelGitHubLogin()}
					onLogout={() => void githubLogout()}
				/>
			</div>

			{confirmingLeave && (
				<LeaveConfirmationDialog
					code={confirmingLeave}
					onConfirm={() => {
						void handleLeave(confirmingLeave);
						setConfirmingLeave(null);
					}}
					onCancel={() => setConfirmingLeave(null)}
				/>
			)}
		</div>
	);
}

interface StatusSectionProps {
	identity: IdentityState | null;
	onSetPresenceStatus: (status: PresenceStatus) => Promise<void>;
}

const STATUS_OPTIONS: { value: PresenceStatus; label: string }[] = [
	{ value: 'online', label: 'Online' },
	{ value: 'dnd', label: 'Do Not Disturb' },
	{ value: 'away', label: 'Away' },
];

function StatusSection({ identity, onSetPresenceStatus }: StatusSectionProps) {
	const localStatus = identity?.presenceStatus ?? 'online';
	const effectiveStatus = identity?.effectiveStatus ?? 'online';
	const isAutoAway = effectiveStatus === 'away' && localStatus === 'online';
	const [statusError, setStatusError] = useState<string | null>(null);

	async function handleChange(value: PresenceStatus) {
		setStatusError(null);
		try {
			await onSetPresenceStatus(value);
		} catch (err) {
			setStatusError(err instanceof Error ? err.message : 'Failed to update status.');
		}
	}

	const displayName = identity?.displayName?.trim() || 'You';

	return (
		<div className="status-section">
			<div className="status-row">
				<Avatar
					name={displayName}
					imageBase64={identity?.avatar}
					status={effectiveStatus}
					size={34}
				/>
				<div className="status-copy">
					<strong>{displayName}</strong>
					{isAutoAway && <span className="caption status-auto">Away — auto</span>}
				</div>
			</div>
			<div className="status-picker">
				{STATUS_OPTIONS.map((option) => (
					<button
						key={option.value}
						className={`status-option ${localStatus === option.value ? 'status-option-active' : ''}`}
						onClick={() => void handleChange(option.value)}
						title={option.label}
					>
						<span
							className="status-dot"
							style={{
								background:
									option.value === 'online'
										? '#34c759'
										: option.value === 'dnd'
											? '#ff9f0a'
											: '#ff453a',
							}}
						/>
						<span className="status-label">{option.label}</span>
					</button>
				))}
			</div>
			{statusError && (
				<p className="name-save-error" data-testid="status-error">
					{statusError}
				</p>
			)}
		</div>
	);
}

function UpdateStatus({
	state,
	onCheck,
	onInstall,
	onConfirmInstall,
	onCancelInstall,
}: {
	state: UpdateState;
	onCheck: () => void;
	onInstall: () => void;
	onConfirmInstall: () => void;
	onCancelInstall: () => void;
}) {
	if (state.phase === 'idle') return null;

	const labels: Record<Exclude<UpdateState['phase'], 'idle'>, string> = {
		checking: 'Checking for updates…',
		available: `Update available${state.version ? ` (v${state.version})` : ''}`,
		downloading: state.progress !== undefined ? `Downloading update… ${Math.round(state.progress)}%` : 'Downloading update…',
		downloaded: `Update ready${state.version ? ` (v${state.version})` : ''}`,
		confirm: `Update ready${state.version ? ` (v${state.version})` : ''} — restart required`,
		error: state.error ?? 'Update error',
	};

	const isError = state.phase === 'error';
	const isDownloaded = state.phase === 'downloaded';
	const isConfirm = state.phase === 'confirm';

	return (
		<div className={isError ? 'update-status update-error' : 'update-status'}>
			<span className="update-status-text">{labels[state.phase]}</span>
			{isError && (
				<button className="button-small" onClick={onCheck}>
					Retry
				</button>
			)}
			{isDownloaded && (
				<button className="button-small" onClick={onInstall}>
					Install
				</button>
			)}
			{isConfirm && (
				<>
					<button className="button-small" onClick={onConfirmInstall}>
						Install now
					</button>
					<button className="button-small" onClick={onCancelInstall}>
						Later
					</button>
				</>
			)}
		</div>
	);
}

interface GitHubSectionProps {
	identity: IdentityState | null;
	loginState: GitHubLoginState;
	onStart: () => void;
	onCancel: () => void;
	onLogout: () => void;
}

function GitHubSection({
	identity,
	loginState,
	onStart,
	onCancel,
	onLogout,
}: GitHubSectionProps) {
	const githubLogin = identity?.githubLogin;
	const displayName = identity?.displayName?.trim() || githubLogin || 'GitHub';
	const [codeCopied, setCodeCopied] = useState(false);
	const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
		};
	}, []);

	async function handleCopyUserCode(code: string) {
		try {
			await navigator.clipboard.writeText(code);
		} catch {
			return;
		}
		setCodeCopied(true);
		if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
		copyTimeoutRef.current = setTimeout(() => {
			setCodeCopied(false);
			copyTimeoutRef.current = null;
		}, CODE_COPY_FEEDBACK_MS);
	}

	if (loginState.phase === 'requesting') {
		return (
			<div className="github-row">
				<span className="spinner" />
				<div className="github-copy">
					<strong>Requesting GitHub code…</strong>
				</div>
			</div>
		);
	}

	if (loginState.phase === 'awaiting') {
		return (
			<div className="github-panel">
				<div className="github-row">
					<div className="github-copy">
						<strong>Finish sign-in on GitHub</strong>
						<span className="caption">Browser opened. The code is in your clipboard.</span>
					</div>
				</div>
				<div className="code-row">
					<span className="user-code">{loginState.userCode}</span>
					{loginState.userCode && (
						<button
							type="button"
							className="button-small"
							data-testid="github-copy-code-button"
							onClick={() => void handleCopyUserCode(loginState.userCode!)}
						>
							{codeCopied ? 'Copied' : 'Copy'}
						</button>
					)}
					<button className="button-small" onClick={onCancel}>
						Cancel
					</button>
				</div>
			</div>
		);
	}

	if (loginState.phase === 'fetching') {
		return (
			<div className="github-row">
				<span className="spinner" />
				<div className="github-copy">
					<strong>Fetching profile…</strong>
				</div>
			</div>
		);
	}

	if (loginState.phase === 'failed') {
		return (
			<div className="github-panel">
				<div className="github-copy">
					<strong>GitHub sign-in failed</strong>
					<span className="caption">{loginState.error}</span>
				</div>
				<div className="github-actions">
					<button className="button-small" onClick={onStart}>
						Retry
					</button>
				</div>
			</div>
		);
	}

	if (githubLogin) {
		return (
			<div className="github-row">
				<Avatar name={displayName} imageBase64={identity?.avatar} />
				<div className="github-copy">
					<strong>Signed in as {displayName}</strong>
					<span className="caption">@{githubLogin}</span>
				</div>
				<button className="button-small" onClick={onLogout}>
					Sign out
				</button>
			</div>
		);
	}

	return (
		<div className="github-row">
			<div className="github-copy">
				<strong>Sign in with GitHub</strong>
				<span className="caption">Import your public profile and avatar.</span>
			</div>
			<button className="button-small" onClick={onStart}>
				Sign in
			</button>
		</div>
	);
}

interface CircleSectionProps {
	circle: CircleState;
	selfMemberId?: string;
	colorIndex: number;
	message: string;
	recipient: string;
	sendError: string;
	imagePaths: string[];
	onMessageChange: (text: string) => void;
	onRecipientChange: (to: string) => void;
	onSend: () => void;
	onLeave: () => void;
	onAttachImages: () => void;
	onRemoveImage: (index: number) => void;
	onPaste: (e: React.ClipboardEvent<HTMLInputElement>) => void;
}

function CircleSection({
	circle,
	selfMemberId,
	colorIndex,
	message,
	recipient,
	sendError,
	imagePaths,
	onMessageChange,
	onRecipientChange,
	onSend,
	onLeave,
	onAttachImages,
	onRemoveImage,
	onPaste,
}: CircleSectionProps) {
	const color = useMemo(() => getCircleColor(colorIndex), [colorIndex]);
	const otherMembers = useMemo(
		() => circle.members.filter((m) => !selfMemberId || m.memberId !== selfMemberId),
		[circle.members, selfMemberId],
	);
	const [codeCopied, setCodeCopied] = useState(false);
	const codeCopyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (codeCopyTimeoutRef.current) clearTimeout(codeCopyTimeoutRef.current);
		};
	}, []);

	async function handleCopyCode(e: React.MouseEvent) {
		e.stopPropagation();
		try {
			await navigator.clipboard.writeText(circle.code);
		} catch {
			return;
		}
		setCodeCopied(true);
		if (codeCopyTimeoutRef.current) clearTimeout(codeCopyTimeoutRef.current);
		codeCopyTimeoutRef.current = setTimeout(() => {
			setCodeCopied(false);
			codeCopyTimeoutRef.current = null;
		}, CODE_COPY_FEEDBACK_MS);
	}

	return (
		<div className="circle-section">
			<div className="circle-header">
				<span className="status-dot" style={{ background: circle.isConnected ? '#34c759' : '#ff9f0a' }} />
				<span className="circle-code">{circle.code}</span>
				<span
					className="circle-dot"
					style={{ background: color, width: 8, height: 8, borderRadius: '50%', marginLeft: 4 }}
				/>
				<button
					className="icon-button copy-code-button"
					title="Copy code"
					aria-label={`Copy channel code ${circle.code}`}
					data-testid={`copy-code-button-${circle.code}`}
					onClick={(e) => void handleCopyCode(e)}
				>
					{codeCopied ? '✓' : '📋'}
				</button>
				<div style={{ flex: 1 }} />
				<button
					className="icon-button"
					title="Leave channel"
					data-testid="leave-circle-button"
					onClick={onLeave}
				>
					➡️
				</button>
			</div>

			{otherMembers.length === 0 ? (
				<p className="caption">No one else online</p>
			) : (
				<div className="member-row">
					<div className="avatar-stack">
						{otherMembers.slice(0, 8).map((m) => (
							<Avatar
								key={m.memberId}
								name={memberLabel(m)}
								imageBase64={m.avatar}
								imageURL={m.avatarURL}
								status={m.status}
								size={16}
							/>
						))}
					</div>
					<span className="member-names">
						{otherMembers.map((m) => memberLabel(m)).join(', ')}
					</span>
				</div>
			)}

			<RecipientChipRow
				members={otherMembers}
				recipient={recipient}
				onRecipientChange={onRecipientChange}
			/>

			<div className="send-row">
				<button
					className="icon-button"
					onClick={onAttachImages}
					title="Attach images"
					disabled={imagePaths.length >= 8}
				>
					🖼️
				</button>
				<input
					className="frosted-field"
					placeholder={
						imagePaths.length > 0
							? `Caption ${imagePaths.length} image${imagePaths.length === 1 ? '' : 's'}…`
							: 'Message…'
					}
					value={message}
					maxLength={MAX_MESSAGE_CHARS}
					onChange={(e) => onMessageChange(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter') onSend();
					}}
					onPaste={onPaste}
				/>
				<button className="icon-button" onClick={onSend} disabled={!message.trim() && imagePaths.length === 0}>
					➤
				</button>
			</div>
			{imagePaths.length > 0 && (
				<div className="image-attachments">
					{imagePaths.map((path, i) => (
						<span key={`${path}-${i}`} className="image-attachment-chip">
							<span>{path.split(/[/\\]/).pop()}</span>
							<button
								className="icon-button"
								onClick={() => onRemoveImage(i)}
								title="Remove"
							>
								×
							</button>
						</span>
					))}
				</div>
			)}
			{sendError && <p className="compose-error">{sendError}</p>}
		</div>
	);
}

interface RecipientChipRowProps {
	members: Member[];
	recipient: string;
	onRecipientChange: (to: string) => void;
}

function RecipientChipRow({ members, recipient, onRecipientChange }: RecipientChipRowProps) {
	const values = ['', ...members.map((m) => m.memberId)];
	const tabStopValue = values.includes(recipient) ? recipient : '';
	const chipRefs = useRef(new Map<string, HTMLButtonElement>());

	function selectAndFocus(value: string) {
		onRecipientChange(value);
		chipRefs.current.get(value)?.focus();
	}

	function handleChipKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, currentValue: string) {
		let delta: number;
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			delta = 1;
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			delta = -1;
		} else {
			return;
		}
		e.preventDefault();
		const index = values.indexOf(currentValue);
		if (index === -1) return;
		selectAndFocus(values[(index + delta + values.length) % values.length]);
	}

	function chipRef(value: string) {
		return (node: HTMLButtonElement | null) => {
			if (node) {
				chipRefs.current.set(value, node);
			} else {
				chipRefs.current.delete(value);
			}
		};
	}

	return (
		<div className="recipient-row" role="radiogroup" aria-label="Recipient" data-testid="recipient-row">
			<button
				type="button"
				role="radio"
				ref={chipRef('')}
				className={`recipient-chip${recipient === '' ? ' selected' : ''}`}
				title="Everyone"
				aria-label="Everyone"
				aria-checked={recipient === ''}
				tabIndex={tabStopValue === '' ? 0 : -1}
				data-testid="recipient-chip-all"
				onClick={() => onRecipientChange('')}
				onKeyDown={(e) => handleChipKeyDown(e, '')}
			>
				<span className="recipient-chip-globe" aria-hidden="true">
					🌐
				</span>
			</button>

			{members.map((m) => {
				const label = memberLabel(m);
				const selected = recipient === m.memberId;
				return (
					<button
						key={m.memberId}
						type="button"
						role="radio"
						ref={chipRef(m.memberId)}
						className={`recipient-chip${selected ? ' selected' : ''}`}
						title={label}
						aria-label={label}
						aria-checked={selected}
						tabIndex={tabStopValue === m.memberId ? 0 : -1}
						data-testid={`recipient-chip-${m.memberId}`}
						onClick={() => onRecipientChange(m.memberId)}
						onKeyDown={(e) => handleChipKeyDown(e, m.memberId)}
					>
						<Avatar
							name={label}
							size={22}
							imageBase64={m.avatar}
							imageURL={m.avatarURL}
							status={m.status}
						/>
					</button>
				);
			})}

			{members.length === 0 && <p className="caption recipient-empty">No one else online</p>}
		</div>
	);
}

interface LeaveConfirmationDialogProps {
	code: string;
	onConfirm: () => void;
	onCancel: () => void;
}

function getDataTestId(target: unknown): string | undefined {
	if (!target || typeof target !== 'object') return undefined;
	const node = target as HTMLElement;
	if (node.dataset?.testid) return node.dataset.testid;
	const instance = target as { props?: { 'data-testid'?: string } };
	return instance.props?.['data-testid'];
}

function LeaveConfirmationDialog({ code, onConfirm, onCancel }: LeaveConfirmationDialogProps) {
	const cancelRef = useRef<HTMLButtonElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		cancelRef.current?.focus();
	}, []);

	const titleId = `leave-dialog-title-${code}`;

	function handleOverlayKeyDown(e: React.KeyboardEvent) {
		if (e.key === 'Escape') {
			onCancel();
			return;
		}

		if (e.key !== 'Tab') return;

		const targetTestId = getDataTestId(e.target);
		if (e.shiftKey && targetTestId === 'leave-dialog-cancel') {
			e.preventDefault();
			confirmRef.current?.focus();
		} else if (!e.shiftKey && targetTestId === 'leave-dialog-confirm') {
			e.preventDefault();
			cancelRef.current?.focus();
		}
	}

	return (
		<div
			className="leave-dialog-overlay"
			data-testid="leave-dialog-overlay"
			role="presentation"
			onClick={(e) => {
				if (e.target === e.currentTarget) onCancel();
			}}
			onKeyDown={handleOverlayKeyDown}
		>
			<div
				className="leave-dialog glass"
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				onClick={(e) => e.stopPropagation()}
			>
				<h3 id={titleId} className="leave-dialog-title" data-testid="leave-dialog-title">
					Leave channel &apos;{code}&apos;?
				</h3>
				<div className="leave-dialog-actions">
					<button
						ref={cancelRef}
						className="button-small"
						data-testid="leave-dialog-cancel"
						onClick={onCancel}
					>
						Cancel
					</button>
					<button
						ref={confirmRef}
						className="button-primary"
						data-testid="leave-dialog-confirm"
						onClick={onConfirm}
					>
						Leave
					</button>
				</div>
			</div>
		</div>
	);
}
