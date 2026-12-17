import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/app-store';
import { Avatar } from './Avatar';
import { clipboardEventHasImage, pasteClipboardImage } from '../lib/clipboard-image';
import { formatSkippedImages } from '../../shared/send-result';
import { memberLabel } from '../../shared/member-label';
import type { LastPaletteTarget, PresenceStatus } from '../../shared/types';
import { resolvePaletteStartIndex } from '../lib/resolve-palette-start-index';
import { MAX_MESSAGE_CHARS, clampMessageText } from '@munkel/shared-wire/message-limits';
import { MAX_IMAGES_PER_MESSAGE } from '@munkel/shared-wire/wire-constants';

interface Recipient {
	id: string;
	label: string;
	circle: string;
	isEveryone: boolean;
	memberId?: string;
	circleCode: string;
	imageBase64?: string;
	imageURL?: string;
	status?: PresenceStatus;
}

export default function PaletteWindow() {
	const { state, sendChat, sendImages, selectImages } = useAppStore();
	const [query, setQuery] = useState('');
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [target, setTarget] = useState<Recipient | null>(null);
	const [message, setMessage] = useState('');
	const [imagePaths, setImagePaths] = useState<string[]>([]);
	const imagePathsRef = useRef<string[]>([]);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [remembered, setRemembered] = useState<LastPaletteTarget | null>(null);
	const [openToken, setOpenToken] = useState(0);
	const selectionPendingRef = useRef(true);
	const composeEpochRef = useRef(0);
	const selectedRowRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		imagePathsRef.current = imagePaths;
	}, [imagePaths]);

	const recipients = useMemo<Recipient[]>(() => {
		const out: Recipient[] = [];
		const selfMemberId = state.identity?.memberId;
		for (const c of state.circles) {
			out.push({
				id: `all-${c.code}`,
				label: `Everyone in ${c.code}`,
				circle: c.code,
				isEveryone: true,
				circleCode: c.code,
			});
			for (const m of c.members) {
				if (selfMemberId && m.memberId === selfMemberId) continue;
				out.push({
					id: m.memberId,
					label: memberLabel(m),
					circle: c.code,
					isEveryone: false,
					memberId: m.memberId,
					circleCode: c.code,
					imageBase64: m.avatar,
					imageURL: m.avatarURL,
					status: m.status,
				});
			}
		}
		return out;
	}, [state.circles, state.identity?.memberId]);

	const filtered = useMemo(() => {
		const q = query.toLowerCase();
		return recipients.filter(
			(r) => r.label.toLowerCase().includes(q) || r.circle.toLowerCase().includes(q)
		);
	}, [recipients, query]);

	const safeSelectedIndex = filtered.length === 0 ? -1 : Math.min(selectedIndex, filtered.length - 1);

	function clearCompose() {
		composeEpochRef.current += 1;
		for (const imgPath of imagePathsRef.current) {
			void window.electronAPI.discardClipboardImage(imgPath);
		}
		imagePathsRef.current = [];
		setTarget(null);
		setMessage('');
		setImagePaths([]);
		setError(null);
	}

	useEffect(() => {
		void window.electronAPI.getLastPaletteTarget().then(setRemembered);
		const removeShow = window.electronAPI.onPaletteShow(() => {
			selectionPendingRef.current = true;
			setQuery('');
			setOpenToken((n) => n + 1);
		});
		const removeHide = window.electronAPI.onPaletteHide(() => {
			clearCompose();
		});
		return () => {
			removeShow();
			removeHide();
		};
	}, []);

	useEffect(() => {
		if (!selectionPendingRef.current || remembered === null || recipients.length === 0) return;
		selectionPendingRef.current = false;
		setSelectedIndex(resolvePaletteStartIndex(recipients, remembered));
	}, [openToken, remembered, recipients]);

	useEffect(() => {
		if (target || safeSelectedIndex < 0) return;
		selectedRowRef.current?.scrollIntoView?.({ block: 'nearest' });
	}, [target, safeSelectedIndex]);

	function rememberRecipient(r: Recipient) {
		selectionPendingRef.current = false;
		const next: LastPaletteTarget = { channel: r.circleCode, member: r.isEveryone ? null : (r.memberId ?? null) };
		setRemembered(next);
		window.electronAPI.setLastPaletteTarget(next);
	}

	function moveSelection(index: number) {
		setSelectedIndex(index);
		const r = filtered[index];
		if (r) rememberRecipient(r);
	}

	function handleKeyDown(e: React.KeyboardEvent) {
		if (target) {
			if (e.key === 'Escape') {
				clearCompose();
			}
			return;
		}

		if (e.key === 'ArrowDown') {
			e.preventDefault();
			moveSelection(Math.min(safeSelectedIndex + 1, Math.max(filtered.length - 1, 0)));
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			moveSelection(Math.max(safeSelectedIndex - 1, 0));
		} else if (e.key === 'Enter') {
			const selected = filtered[safeSelectedIndex];
			if (selected) {
				rememberRecipient(selected);
				setTarget(selected);
				setQuery('');
				setSelectedIndex(0);
			}
		} else if (e.key === 'Escape') {
			window.electronAPI.hideWindow();
		}
	}

	async function handleAttachImages() {
		setError(null);
		try {
			const paths = await selectImages();
			if (paths && paths.length > 0) {
				setImagePaths((prev) => [...prev, ...paths].slice(0, MAX_IMAGES_PER_MESSAGE));
			}
		} catch (err) {
			console.error('[palette] select images failed', err);
		}
	}

	async function handleMessagePaste(e: React.ClipboardEvent<HTMLInputElement>) {
		if (!clipboardEventHasImage(e) || imagePaths.length >= MAX_IMAGES_PER_MESSAGE || sending) return;
		const fallbackText = e.clipboardData?.getData('text/plain') ?? '';
		const selStart = e.currentTarget?.selectionStart ?? null;
		const selEnd = e.currentTarget?.selectionEnd ?? selStart;
		const epoch = composeEpochRef.current;
		e.preventDefault();
		const path = await pasteClipboardImage();
		if (path) {
			if (composeEpochRef.current !== epoch) {
				void window.electronAPI.discardClipboardImage(path);
				return;
			}
			setImagePaths((prev) => [...prev, path].slice(0, MAX_IMAGES_PER_MESSAGE));
		} else if (fallbackText) {
			setMessage((prev) => {
				const next =
					selStart === null
						? prev + fallbackText
						: prev.slice(0, selStart) + fallbackText + prev.slice(selEnd ?? selStart);
				return clampMessageText(next);
			});
		}
	}

	async function handleSend() {
		if (!target || sending) return;
		const text = message.trim();
		if (!text && imagePaths.length === 0) return;

		setSending(true);
		setError(null);
		try {
			const to = target.isEveryone ? undefined : target.memberId;
			if (imagePaths.length > 0) {
				const result = await sendImages(target.circleCode, imagePaths, text, to);
				if (!result.ok) {
					setError(result.error ?? 'Channel offline — message not sent.');
					return;
				}
				imagePathsRef.current = [];
				setMessage('');
				setImagePaths([]);
				if (result.skipped?.length) {
					setError(formatSkippedImages(result.skipped));
					return;
				}
			} else {
				const result = await sendChat(target.circleCode, text, to);
				if (!result.ok) {
					setError(result.error ?? 'Channel offline — message not sent.');
					return;
				}
				imagePathsRef.current = [];
				setMessage('');
				setImagePaths([]);
			}
			clearCompose();
			setQuery('');
			setSelectedIndex(0);
			window.electronAPI.hideWindow();
		} finally {
			setSending(false);
		}
	}

	const canSend = (message.trim().length > 0 || imagePaths.length > 0) && !sending;

	if (target) {
		return (
			<div className="palette glass">
				<div className="palette-header">
					<button className="icon-button" onClick={clearCompose} title="Back">
						←
					</button>
					<Avatar
						name={target.label}
						size={22}
						isEveryone={target.isEveryone}
						imageBase64={target.imageBase64}
						imageURL={target.imageURL}
						status={target.status}
					/>
					<span className="target-name">{target.label}</span>
					<span className="circle-name">{target.circle}</span>
				</div>
				<div className="palette-divider" />
				<div className="compose-row">
					<button
						className="icon-button"
						onClick={() => void handleAttachImages()}
						title="Attach images"
						disabled={imagePaths.length >= MAX_IMAGES_PER_MESSAGE || sending}
					>
						🖼️
					</button>
					<input
						className="frosted-field"
						placeholder={
							imagePaths.length > 0
								? `Caption ${imagePaths.length} image${imagePaths.length === 1 ? '' : 's'}…`
								: `Message ${target.label}…`
						}
						value={message}
						maxLength={MAX_MESSAGE_CHARS}
						onChange={(e) => {
							setMessage(clampMessageText(e.target.value));
							if (error) setError(null);
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter' && canSend) {
								void handleSend();
							}
							if (e.key === 'Escape') clearCompose();
						}}
						onPaste={(e) => void handleMessagePaste(e)}
						autoFocus
					/>
					<button
						className="icon-button"
						disabled={!canSend}
						onClick={() => void handleSend()}
						title="Send"
					>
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
									onClick={() => {
										void window.electronAPI.discardClipboardImage(path);
										setImagePaths((prev) => prev.filter((_, idx) => idx !== i));
									}}
									title="Remove"
									disabled={sending}
								>
									×
								</button>
							</span>
						))}
					</div>
				)}
				{error && <p className="compose-error">{error}</p>}
			</div>
		);
	}

	return (
		<div className="palette glass">
			<div className="palette-search">
				<span className="search-icon">➤</span>
				<input
					className="frosted-field"
					placeholder="Send to… (name or channel)"
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						selectionPendingRef.current = false;
						setSelectedIndex(0);
					}}
					onKeyDown={handleKeyDown}
					autoFocus
				/>
			</div>
			<div className="palette-divider" />
			<div className="recipient-list">
				{state.circles.length === 0 ? (
					<div className="empty-state">
						<span className="caption">
							No channels joined yet. Open the Munkel menu and join or create one.
						</span>
					</div>
				) : filtered.length === 0 ? (
					<div className="empty-state">
						<span className="caption">No matches.</span>
					</div>
				) : (
					filtered.map((r, i) => (
						<div
							key={r.id}
							ref={i === safeSelectedIndex ? selectedRowRef : undefined}
							className={`recipient-row ${i === safeSelectedIndex ? 'selected' : ''}`}
							onClick={() => {
								rememberRecipient(r);
								setSelectedIndex(i);
								setTarget(r);
							}}
							onMouseEnter={() => setSelectedIndex(i)}
						>
							<Avatar
								name={r.label}
								size={24}
								isEveryone={r.isEveryone}
								imageBase64={r.imageBase64}
								imageURL={r.imageURL}
								status={r.status}
							/>
							<span className="recipient-label">{r.label}</span>
							<span className="recipient-circle">{r.circle}</span>
						</div>
					))
				)}
			</div>
		</div>
	);
}
