import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Avatar } from './Avatar';
import { TickerText } from './TickerText';
import ImagePreviewOverlay from './ImagePreviewOverlay';
import { useAppStore } from '../store/app-store';
import { resolveReplyRecipient } from '../lib/resolve-reply-recipient';
import { resolveNotchRecipient, resolveNotchSender } from '../lib/resolve-notch-sender';
import { shouldOpenReplyOnMessageClick } from '../lib/should-open-reply-on-message-click';
import { useNotchLifecycle, type NotchHistoryEntry } from '../lib/useNotchLifecycle';
import { resolveNotchResizeHeight } from '../lib/notch-resize-height';
import { copyAvifBase64ToClipboardAsPng } from '../lib/copy-image-to-clipboard';
import { tokenizeUrls } from '../lib/url-tokens';
import type { IncomingImage } from '../../shared/types';
import { normalizeSafeImageMime } from '../../shared/image-mime';
import { useImagePreview } from '../lib/useImagePreview';
import {
	notchPreviewWidensWindow,
	resolveHoveredPreviewImage,
	resolveNotchPreviewOwner,
} from '../lib/resolve-notch-preview-owner';
import {
	type FullImageCacheEntry,
	getFullImageCacheEntry,
	pruneFullImageCache,
	setFullImageCacheEntry,
} from '../lib/full-image-cache';
import { MAX_MESSAGE_CHARS, clampMessageText } from '@munkel/shared-wire/message-limits';

const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const ringStyle = { '--ring-circumference': `${RING_CIRCUMFERENCE}` } as CSSProperties;

export const RESIZE_REPORT_DEBOUNCE_MS = 80;
const HOVER_COPY_PING_THROTTLE_MS = 1_000;
const SENT_CONFIRMATION_MS = 1_500;
const NOTCH_DEFAULT_HEIGHT_FALLBACK = 180;
const COPY_IMAGE_FEEDBACK_MS = 1_500;

function resolveCopyImage(
	entry: NotchHistoryEntry,
	fullImages: Map<string, FullImageCacheEntry>,
	preferredImageId: string | null,
): FullImageCacheEntry | undefined {
	if (preferredImageId && entry.images?.some((img) => img.id === preferredImageId)) {
		const preferred = fullImages.get(preferredImageId);
		if (preferred) return preferred;
	}
	const firstImageId = entry.images?.[0]?.id;
	return firstImageId ? fullImages.get(firstImageId) : undefined;
}

export default function NotchWidget() {
	const { sendChat, state } = useAppStore();

	const [replyText, setReplyText] = useState('');
	const [replyPrivate, setReplyPrivate] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const replyInputRef = useRef<HTMLInputElement>(null);
	const widgetRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef(true);
	const [notchHeight, setNotchHeight] = useState(NOTCH_DEFAULT_HEIGHT_FALLBACK);
	const [copiedImageId, setCopiedImageId] = useState<string | null>(null);
	const copyImageFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const linkPointerDownRef = useRef<{ x: number; y: number } | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (copyImageFeedbackTimerRef.current) {
				clearTimeout(copyImageFeedbackTimerRef.current);
				copyImageFeedbackTimerRef.current = null;
			}
		};
	}, []);

	const [sentConfirmation, setSentConfirmation] = useState<{ entryId: string; label: string } | null>(null);
	const sentConfirmationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const sentConfirmationRef = useRef<{ entryId: string; label: string } | null>(null);
	useEffect(() => {
		sentConfirmationRef.current = sentConfirmation;
	}, [sentConfirmation]);

	const clearSentConfirmation = useCallback(() => {
		if (sentConfirmationTimerRef.current) {
			clearTimeout(sentConfirmationTimerRef.current);
			sentConfirmationTimerRef.current = null;
		}
		setSentConfirmation(null);
	}, []);

	useEffect(() => {
		return () => {
			if (sentConfirmationTimerRef.current) clearTimeout(sentConfirmationTimerRef.current);
		};
	}, []);

	const [notchHovered, setNotchHovered] = useState(false);
	const [hoveredEntryId, setHoveredEntryId] = useState<string | null>(null);
	const notchHoveredRef = useRef(false);
	const hoveredEntryIdRef = useRef<string | null>(null);
	useEffect(() => {
		notchHoveredRef.current = notchHovered;
	}, [notchHovered]);
	useEffect(() => {
		hoveredEntryIdRef.current = hoveredEntryId;
	}, [hoveredEntryId]);
	const hoverCopyUnavailableRef = useRef(false);
	const lastHoverCopyPingRef = useRef(0);

	const [expandedHistoryIds, setExpandedHistoryIds] = useState<Set<string>>(new Set());
	const toggleHistoryExpanded = useCallback((id: string) => {
		setExpandedHistoryIds((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

	const {
		previewImageID,
		hoveredImageID,
		requestPreview: requestImagePreview,
		endPreview: endImagePreview,
		clearPreview,
	} = useImagePreview();
	const hoveredImageIDRef = useRef<string | null>(null);
	useEffect(() => {
		hoveredImageIDRef.current = hoveredImageID;
	}, [hoveredImageID]);

	const [previewImage, setPreviewImage] = useState<IncomingImage | null>(null);
	const [fullImage, setFullImage] = useState<FullImageCacheEntry | null>(null);
	const [previewLoading, setPreviewLoading] = useState(false);
	const [previewError, setPreviewError] = useState<string | null>(null);
	const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
	const previewEpoch = useRef(0);

	const handleNotchHide = useCallback(() => {
		setReplyText('');
		setError(null);
		clearSentConfirmation();
		setNotchHovered(false);
		setHoveredEntryId(null);
		setExpandedHistoryIds(new Set());
		setCopiedImageId(null);
		clearPreview();
	}, [clearSentConfirmation, clearPreview]);
	const lifecycle = useNotchLifecycle({
		onNotchHide: handleNotchHide,
	});
	const messagePointerDown = useRef<{ id: string; x: number; y: number } | null>(null);

	const {
		history,
		newest,
		phase,
		ui,
		reopening,
		replyOpen,
		replyingTo,
		copiedId,
		unread,
		openReply: openReplyLifecycle,
		closeReply,
		onNotchMessage,
		copyText,
		scheduleHoverLeave,
		cancelHoverLeave,
		reopenFromHoverTarget,
	} = lifecycle;

	const urlTokensByEntryId = useMemo(() => {
		const map = new Map<string, ReturnType<typeof tokenizeUrls>>();
		for (const entry of history) {
			map.set(entry.id, tokenizeUrls(entry.text));
		}
		return map;
	}, [history]);

	const replyingToRef = useRef<string | null>(null);
	useEffect(() => {
		replyingToRef.current = replyingTo;
	}, [replyingTo]);

	useEffect(() => {
		const el = widgetRef.current;
		if (!el || typeof ResizeObserver === 'undefined') return;
		let debounceTimer: ReturnType<typeof setTimeout> | undefined;
		const collapsed =
			history.length > 0 &&
			!reopening &&
			!replyOpen &&
			(phase === 'peek' || phase === 'retracted');
		const report = (immediate = false) => {
			if (el.offsetHeight > 0) {
				setNotchHeight((prev) => (prev === el.offsetHeight ? prev : el.offsetHeight));
			}
			const height = resolveNotchResizeHeight({
				offsetHeight: el.offsetHeight,
				historyLength: history.length,
				phase,
				reopening,
				replyOpen,
			});
			const send = () => void window.electronAPI.notchResize(height);
			if (immediate || collapsed) {
				if (debounceTimer) clearTimeout(debounceTimer);
				send();
				return;
			}
			if (debounceTimer) clearTimeout(debounceTimer);
			debounceTimer = setTimeout(send, RESIZE_REPORT_DEBOUNCE_MS);
		};
		const observer = new ResizeObserver(() => report(false));
		observer.observe(el);
		report(true);
		return () => {
			observer.disconnect();
			if (debounceTimer) clearTimeout(debounceTimer);
		};
	}, [history.length, phase, reopening, replyOpen]);

	useEffect(() => {
		if (replyOpen) clearPreview();
	}, [replyOpen, clearPreview]);

	const expanded = ui === 'open' || replyOpen || phase === 'full';
	const widgetClass = newest
		? expanded
			? ui === 'open'
				? 'notch-reopened'
				: 'notch-full'
			: `notch-${phase}`
		: 'notch-retracted';

	const [fullImages, setFullImages] = useState<Map<string, FullImageCacheEntry>>(new Map());
	const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
	const fullImagesRef = useRef(fullImages);
	useEffect(() => {
		fullImagesRef.current = fullImages;
	}, [fullImages]);
	const requestedImagesRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		if (!copiedImageId) return;
		if (copyImageFeedbackTimerRef.current) {
			clearTimeout(copyImageFeedbackTimerRef.current);
		}
		copyImageFeedbackTimerRef.current = setTimeout(() => {
			setCopiedImageId(null);
			copyImageFeedbackTimerRef.current = null;
		}, COPY_IMAGE_FEEDBACK_MS);
		return () => {
			if (copyImageFeedbackTimerRef.current) {
				clearTimeout(copyImageFeedbackTimerRef.current);
			}
		};
	}, [copiedImageId]);

	useEffect(() => {
		const liveIds = new Set<string>();
		for (const entry of history) {
			for (const img of entry.images ?? []) liveIds.add(img.id);
		}

		requestedImagesRef.current.forEach((id) => {
			if (!liveIds.has(id)) requestedImagesRef.current.delete(id);
		});
		setFullImages((current) => {
			let changed = false;
			const next = new Map<string, FullImageCacheEntry>();
			current.forEach((value, id) => {
				if (liveIds.has(id)) next.set(id, value);
				else changed = true;
			});
			return changed ? next : current;
		});
		setFailedImages((current) => {
			let changed = false;
			const next = new Set<string>();
			current.forEach((id) => {
				if (liveIds.has(id)) next.add(id);
				else changed = true;
			});
			return changed ? next : current;
		});
		pruneFullImageCache(liveIds);

		for (const entry of history) {
			for (const img of entry.images ?? []) {
				if (requestedImagesRef.current.has(img.id)) continue;
				requestedImagesRef.current.add(img.id);
				const cached = getFullImageCacheEntry(img.id);
				if (cached) {
					setFullImages((current) => {
						const next = new Map(current);
						next.set(img.id, cached);
						return next;
					});
					continue;
				}
				void window.electronAPI
					.fetchFullImage(entry.group, img.id)
					.then((result) => {
						if (!mountedRef.current) return;
						if (result.ok) {
							const cacheEntry: FullImageCacheEntry = {
								data: result.data,
								mime: normalizeSafeImageMime(result.mime),
							};
							setFullImageCacheEntry(img.id, cacheEntry);
							setFullImages((current) => {
								const next = new Map(current);
								next.set(img.id, cacheEntry);
								return next;
							});
						} else {
							setFailedImages((current) => {
								if (current.has(img.id)) return current;
								const next = new Set(current);
								next.add(img.id);
								return next;
							});
						}
					})
					.catch(() => {
						if (!mountedRef.current) return;
						setFailedImages((current) => {
							if (current.has(img.id)) return current;
							const next = new Set(current);
							next.add(img.id);
							return next;
						});
					});
			}
		}
	}, [history]);

	const hoveredPreviewImage = resolveHoveredPreviewImage(history, previewImageID);
	const previewOwner = resolveNotchPreviewOwner({
		clickLightboxOpen: imagePreviewOpen,
		hoveredPreviewImage,
	});

	useEffect(() => {
		void window.electronAPI.notchSetPreviewActive(notchPreviewWidensWindow(previewOwner));
	}, [previewOwner]);

	const replyOpenRef = useRef(false);
	useEffect(() => {
		replyOpenRef.current = replyOpen;
	}, [replyOpen]);
	const historyRef = useRef(history);
	useEffect(() => {
		historyRef.current = history;
	}, [history]);
	const newestRef = useRef(newest);
	useEffect(() => {
		newestRef.current = newest;
	}, [newest]);

	useEffect(() => {
		setExpandedHistoryIds((current) => {
			if (current.size === 0) return current;
			const validIds = new Set(history.map((entry) => entry.id));
			let changed = false;
			const next = new Set<string>();
			current.forEach((id) => {
				if (validIds.has(id)) next.add(id);
				else changed = true;
			});
			return changed ? next : current;
		});
	}, [history]);

	const sendHoverCopyHint = useCallback((active: boolean) => {
		if (hoverCopyUnavailableRef.current) return;
		void window.electronAPI.notchSetHoverCopyActive(active).then((ok) => {
			if (active && !ok) {
				hoverCopyUnavailableRef.current = true;
				console.warn('[notch] hover-"C" copy unavailable (OS shortcut registration failed) — disabled for this session');
			}
		});
	}, []);

	useEffect(() => {
		sendHoverCopyHint(notchHovered && !replyOpen);
	}, [notchHovered, replyOpen, sendHoverCopyHint]);

	useEffect(() => {
		return () => {
			if (hoverCopyUnavailableRef.current) return;
			void window.electronAPI.notchSetHoverCopyActive(false);
		};
	}, []);

	const reportHoverCopyActivity = useCallback(() => {
		if (!notchHoveredRef.current || replyOpenRef.current) return;
		const now = Date.now();
		if (now - lastHoverCopyPingRef.current < HOVER_COPY_PING_THROTTLE_MS) return;
		lastHoverCopyPingRef.current = now;
		sendHoverCopyHint(true);
	}, [sendHoverCopyHint]);

	useEffect(() => {
		return window.electronAPI.onNotchCopyHovered(() => {
			if (!notchHoveredRef.current || replyOpenRef.current) return;
			const hoveredId = hoveredEntryIdRef.current;
			const hovered = hoveredId ? historyRef.current.find((entry) => entry.id === hoveredId) : undefined;
			const hoveredImgId = hoveredImageIDRef.current;
			const imgOwner = hoveredImgId
				? historyRef.current.find((entry) => entry.images?.some((img) => img.id === hoveredImgId))
				: undefined;
			const target = hovered ?? imgOwner ?? newestRef.current;
			if (!target) return;
			const imageToCopy = resolveCopyImage(target, fullImagesRef.current, hoveredImgId);
			copyText(target, imageToCopy?.data, imageToCopy?.mime);
		});
	}, [copyText]);

	useEffect(() => {
		if (!replyingTo) return;
		let cancelled = false;
		let focusTimer: ReturnType<typeof setTimeout> | undefined;
		void (async () => {
			await window.electronAPI.beginNotchReply();
			if (cancelled) return;
			focusTimer = setTimeout(() => replyInputRef.current?.focus(), 80);
		})();
		return () => {
			cancelled = true;
			if (focusTimer) clearTimeout(focusTimer);
			void window.electronAPI.endNotchReply();
		};
	}, [replyingTo]);

	useEffect(() => {
		const removeMessage = window.electronAPI.onNotchMessage((data) => {
			onNotchMessage(data);
			if (data.isOwn && data.silent) return;
			if (!data.isOwn) {
				clearSentConfirmation();
			}
			if (replyingToRef.current) return;
			if (!data.isOwn || !sentConfirmationRef.current) {
				setReplyText('');
				setError(null);
			}
		});
		const removeUpdate = window.electronAPI.onNotchUpdate((data) => {
			if (replyingToRef.current) return;
			setReplyPrivate(data.isDirect);
		});
		return () => {
			removeMessage();
			removeUpdate();
		};
	}, [onNotchMessage, clearSentConfirmation]);

	useEffect(() => {
		if (!newest || replyingTo) return;
		setReplyPrivate(newest.isDirect);
	}, [newest?.id]);

	useEffect(() => {
		if (!replyingTo) return;
		if (history.some((entry) => entry.id === replyingTo)) return;
		clearSentConfirmation();
		closeReply();
		setReplyText('');
		setError(null);
	}, [history, replyingTo, closeReply, clearSentConfirmation]);

	useEffect(() => {
		if (!previewImage) return;
		const stillExists = history.some((entry) => entry.images?.some((img) => img.id === previewImage.id));
		if (!stillExists) {
			closePreview();
		}
	}, [history, previewImage]);

	useEffect(() => {
		if (previewOwner === 'none') return;
		function onKeyDown(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				e.stopPropagation();
				if (previewOwner === 'click-lightbox') {
					closePreview();
				} else {
					clearPreview();
				}
				return;
			}
			if (
				previewOwner === 'click-lightbox' &&
				(e.key === 'c' || e.key === 'C') &&
				!e.altKey &&
				previewImage
			) {
				e.preventDefault();
				e.stopPropagation();
				const loaded = fullImages.get(previewImage.id);
				const data = fullImage?.data ?? loaded?.data ?? previewImage.thumb;
				const mime = normalizeSafeImageMime(fullImage?.mime ?? loaded?.mime);
				void copyAvifBase64ToClipboardAsPng(data, mime)
					.then(() => {
						if (!mountedRef.current) return;
						setCopiedImageId(previewImage.id);
					})
					.catch(() => {});
			}
		}
		window.addEventListener('keydown', onKeyDown);
		return () => window.removeEventListener('keydown', onKeyDown);
	}, [previewOwner, clearPreview, previewImage, fullImage, fullImages]);

	function openPreview(group: string, img: IncomingImage, e: React.MouseEvent) {
		const epoch = ++previewEpoch.current;
		e.stopPropagation();
		setPreviewImage(img);
		setPreviewError(null);
		setImagePreviewOpen(true);
		const cached = getFullImageCacheEntry(img.id);
		if (cached) {
			setFullImage({ data: cached.data, mime: normalizeSafeImageMime(cached.mime) });
			return;
		}
		setPreviewLoading(true);
		setFullImage(null);
		window.electronAPI
			.fetchFullImage(group, img.id)
			.then((res) => {
				if (res.ok) {
					const safeMime = normalizeSafeImageMime(res.mime);
					const cacheEntry: FullImageCacheEntry = { data: res.data, mime: safeMime };
					setFullImageCacheEntry(img.id, cacheEntry);
					if (mountedRef.current) {
						setFullImages((current) => {
							const next = new Map(current);
							next.set(img.id, cacheEntry);
							return next;
						});
					}
					if (!mountedRef.current || epoch !== previewEpoch.current) return;
					setPreviewLoading(false);
					setFullImage({ data: res.data, mime: safeMime });
					return;
				}
				if (!mountedRef.current || epoch !== previewEpoch.current) return;
				setPreviewLoading(false);
				setPreviewError(res.error);
			})
			.catch((err) => {
				if (!mountedRef.current || epoch !== previewEpoch.current) return;
				setPreviewLoading(false);
				setPreviewError(err instanceof Error ? err.message : String(err));
			});
	}

	function closePreview() {
		previewEpoch.current += 1;
		setPreviewImage(null);
		setFullImage(null);
		setPreviewError(null);
		setPreviewLoading(false);
		setImagePreviewOpen(false);
	}

	function openReply(entry: NotchHistoryEntry) {
		clearSentConfirmation();
		if (replyingTo !== entry.id) {
			setReplyText('');
			setError(null);
		}
		setReplyPrivate(entry.isDirect);
		openReplyLifecycle(entry);
		clearPreview();
	}

	function handleCopyText(entry: NotchHistoryEntry, e: React.MouseEvent) {
		e.stopPropagation();
		const imageToCopy = resolveCopyImage(entry, fullImages, null);
		copyText(entry, imageToCopy?.data, imageToCopy?.mime);
	}

	function openReplyFromMessage(entry: NotchHistoryEntry, e: React.MouseEvent<HTMLDivElement>) {
		const down = messagePointerDown.current;
		const pointerMovedPx =
			down && down.id === entry.id
				? Math.hypot(e.clientX - down.x, e.clientY - down.y)
				: 0;
		const selection = window.getSelection();
		const hasTextSelection =
			!!selection &&
			selection.toString().length > 0 &&
			e.currentTarget.contains(selection.anchorNode);
		if (
			!shouldOpenReplyOnMessageClick({
				replying: replyingTo === entry.id,
				hasTextSelection,
				pointerMovedPx,
			})
		) {
			return;
		}
		openReply(entry);
	}

	async function sendReply(entry: NotchHistoryEntry) {
		const text = replyText.trim();
		if (!text || sending) return;
		setSending(true);
		setError(null);
		try {
			const recipient = resolveReplyRecipient(entry, replyPrivate);
			if (!recipient.ok) {
				setError(recipient.error);
				return;
			}
			const result = await sendChat(entry.group, text, recipient.to);
			if (!result.ok) {
				setError(result.error ?? 'Channel offline — reply not sent.');
				return;
			}
			setReplyText('');
			if (sentConfirmationTimerRef.current) clearTimeout(sentConfirmationTimerRef.current);
			setSentConfirmation({
				entryId: entry.id,
				label: recipient.to !== undefined ? `Sent to ${counterpartFor(entry)}` : 'Sent to all',
			});
			const targetEntryId = entry.id;
			sentConfirmationTimerRef.current = setTimeout(() => {
				if (sentConfirmationRef.current?.entryId !== targetEntryId) return;
				sentConfirmationTimerRef.current = null;
				setSentConfirmation(null);
				closeReply();
			}, SENT_CONFIRMATION_MS);
		} finally {
			setSending(false);
		}
	}

	function senderFor(entry: NotchHistoryEntry): string {
		return resolveNotchSender(entry, state.circles, state.identity);
	}

	function counterpartFor(entry: NotchHistoryEntry): string {
		return resolveNotchRecipient(entry, state.circles) ?? senderFor(entry);
	}

	function handleExternalLinkClick(url: string, e: React.MouseEvent<HTMLAnchorElement>) {
		e.preventDefault();
		e.stopPropagation();
		const down = linkPointerDownRef.current;
		linkPointerDownRef.current = null;
		const movedPx = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 0;
		const selection = typeof window !== 'undefined' ? window.getSelection?.() : null;
		const hasSelection = !!selection && selection.toString().length > 0;
		if (movedPx > 6 || hasSelection) return;
		void window.electronAPI.openExternalUrl(url);
	}

	function handleCopyImage(img: IncomingImage, e: React.MouseEvent) {
		e.stopPropagation();
		const loaded = fullImages.get(img.id);
		const data = loaded?.data ?? img.thumb;
		const mime = normalizeSafeImageMime(loaded?.mime);
		void copyAvifBase64ToClipboardAsPng(data, mime)
			.then(() => {
				if (!mountedRef.current) return;
				setCopiedImageId(img.id);
			})
			.catch(() => {});
	}

	function renderMessageRow(entry: NotchHistoryEntry, options?: { pulse?: boolean; collapsible?: boolean }) {
		const hasImages = !!entry.images?.length;
		const replying = replyingTo === entry.id;
		const collapsible = options?.collapsible ?? false;
		const collapsed = collapsible && !expandedHistoryIds.has(entry.id);
		const sender = senderFor(entry);
		const tokens = collapsible ? (urlTokensByEntryId.get(entry.id) ?? tokenizeUrls(entry.text)) : null;
		const hasUrls = !!tokens?.some((token) => token.type === 'url');

		return (
			<div
				key={entry.id}
				className="history-entry"
				data-testid={`history-entry-${entry.id}`}
				onMouseEnter={() => setHoveredEntryId(entry.id)}
				onMouseLeave={() => setHoveredEntryId((current) => (current === entry.id ? null : current))}
			>
				<div className="message-row">
					<Avatar key={entry.id} name={sender} size={40} pulse={options?.pulse ?? false} />
					<div
						className="message-body"
						onPointerDown={(e) => {
							messagePointerDown.current = { id: entry.id, x: e.clientX, y: e.clientY };
						}}
						onClick={(e) => openReplyFromMessage(entry, e)}
					>
						<div className="message-meta">
							<span className="sender">{entry.isOwn && entry.recipientMemberId ? `Me → ${counterpartFor(entry)}` : sender}</span>
							<span>{entry.isDirect ? '🔒' : '🌐'}</span>
							<span>·</span>
							<span className="circle-dot" style={{ background: entry.groupColor }} />
							<span className="circle-name">{entry.group}</span>
						</div>
						{collapsible ? (
							<p className={collapsed ? 'message-text message-text-collapsed' : 'message-text'}>
								{hasUrls
									? tokens!.map((token, idx) =>
											token.type === 'url' ? (
												<a
													key={idx}
													href={token.url}
													className="message-link"
													onPointerDown={(e) => {
														linkPointerDownRef.current = { x: e.clientX, y: e.clientY };
													}}
													onClick={(e) => handleExternalLinkClick(token.url, e)}
												>
													{token.url}
												</a>
											) : (
												token.text
											),
										)
									: entry.text}
							</p>
						) : (
							<TickerText text={entry.text} className="message-text" />
						)}
						{hasImages && (
							<div className="image-preview-row" onClick={(e) => e.stopPropagation()}>
								{entry.images!.map((img) => (
									<div key={img.id} className="image-preview-thumb-wrap">
										<img
											className="image-preview-thumb"
											src={`data:image/avif;base64,${img.thumb}`}
											alt={`${img.width}×${img.height}`}
											onMouseEnter={() => {
												if (!replyOpen) requestImagePreview(img.id);
											}}
											onMouseLeave={() => endImagePreview(img.id)}
											onClick={(e) => openPreview(entry.group, img, e)}
										/>
										<button
											type="button"
											className="image-thumb-copy-button"
											data-testid={`image-thumb-copy-${img.id}`}
											aria-label="Copy image"
											onClick={(e) => handleCopyImage(img, e)}
										>
											{copiedImageId === img.id ? '✓' : '📋'}
										</button>
									</div>
								))}
							</div>
						)}
					</div>
					{collapsible && (
						<button
							type="button"
							className="icon-button history-expand-button"
							data-testid={`history-expand-${entry.id}`}
							onClick={(e) => {
								e.stopPropagation();
								toggleHistoryExpanded(entry.id);
							}}
							aria-label={collapsed ? 'Expand message' : 'Collapse message'}
							aria-expanded={!collapsed}
						>
							{collapsed ? '▸' : '▾'}
						</button>
					)}
					<button className="icon-button copy-button" onClick={(e) => handleCopyText(entry, e)}>
						{copiedId === entry.id ? '✓' : '📋'}
					</button>
					<button
						className="icon-button reply-button"
						onClick={(e) => {
							e.stopPropagation();
							openReply(entry);
						}}
						aria-label="Reply"
					>
						↩
					</button>
				</div>

				{replying && (
					sentConfirmation && sentConfirmation.entryId === entry.id ? (
						<div
							className="sent-confirmation"
							data-testid={`sent-confirmation-${entry.id}`}
							role="status"
							aria-live="polite"
							aria-label={sentConfirmation.label}
						>
							<span className="sent-confirmation-check" aria-hidden="true">✓</span>
							{sentConfirmation.label}
						</div>
					) : (
						<>
							<div className="reply-field">
								<button
									className="channel-toggle"
									disabled={entry.isOwn === true && !entry.recipientMemberId}
									onClick={() => setReplyPrivate(!replyPrivate)}
									aria-label={replyPrivate ? 'Private reply' : 'Reply to all'}
								>
									{replyPrivate ? '🔒' : '🌐'}
								</button>
								<input
									ref={replyInputRef}
									className="frosted-field"
									placeholder={replyPrivate ? `Private to ${counterpartFor(entry)}…` : 'Reply to all…'}
									value={replyText}
									maxLength={MAX_MESSAGE_CHARS}
									onChange={(e) => {
										setReplyText(clampMessageText(e.target.value));
										if (error) setError(null);
									}}
									onKeyDown={(e) => {
										if (e.key === 'Enter') void sendReply(entry);
										if (e.key === 'Escape') closeReply();
									}}
								/>
								<button
									className="icon-button"
									disabled={!replyText.trim() || sending}
									onClick={() => void sendReply(entry)}
									aria-label="Send"
								>
									➤
								</button>
							</div>
							{error && <p className="reply-error">{error}</p>}
						</>
					)
				)}
			</div>
		);
	}

	return (
		<div className={previewOwner !== 'none' ? 'notch-root notch-root-preview-active' : 'notch-root'}>
			<div
				ref={widgetRef}
				data-testid="notch-widget"
				className={`notch-widget ${widgetClass}`}
				onMouseEnter={() => {
					cancelHoverLeave();
					setNotchHovered(true);
				}}
				onMouseLeave={() => {
					scheduleHoverLeave();
					setNotchHovered(false);
					setHoveredEntryId(null);
					clearPreview();
				}}
				onMouseMove={reportHoverCopyActivity}
			>
			{history.length > 0 && ui === 'collapsed' && (
				<div className="notch-hover-target" onMouseEnter={reopenFromHoverTarget} />
			)}
			<div className="notch-sliver" aria-hidden="true">
				{unread && !expanded && (
					<span className="notch-unread-dot" data-testid="notch-unread-dot" />
				)}
				{phase === 'peek' && !expanded && (
					<svg className="notch-ring" width="20" height="20" viewBox="0 0 20 20" style={ringStyle}>
						<circle className="track" cx="10" cy="10" r={RING_RADIUS} />
						<circle className="progress" cx="10" cy="10" r={RING_RADIUS} />
					</svg>
				)}
				<div className="notch-grabber" />
			</div>

			<div className="notch-inner">
				{ui === 'open' && history.length > 0 ? (
					<div className="notch-content">
						<div className="notch-history-list">
							{history.map((entry) => renderMessageRow(entry, { collapsible: true }))}
						</div>
					</div>
				) : (phase === 'full' || replyOpen) && newest ? (
					<div className="notch-content">
						{renderMessageRow(history.find((e) => e.id === replyingTo) ?? newest, {
							pulse: !replyingTo,
						})}
					</div>
				) : null}
			</div>

			{previewOwner === 'click-lightbox' && previewImage && (
				<div className="image-lightbox-overlay" onClick={closePreview}>
					<div className="image-lightbox-backdrop" />
					<div className="image-lightbox-card" onClick={(e) => e.stopPropagation()}>
						{previewLoading && !fullImage && (
							<div className="image-lightbox-spinner">
								<span className="spinner" />
							</div>
						)}
						{previewError && (
							<div className="image-lightbox-error">⚠️ {previewError}</div>
						)}
						{fullImage && (
							<img
								src={`data:${normalizeSafeImageMime(fullImage.mime)};base64,${fullImage.data}`}
								alt={`${previewImage.width}×${previewImage.height}`}
								width={previewImage.width}
								height={previewImage.height}
							/>
						)}
					</div>
				</div>
			)}
		</div>
			{previewOwner === 'hover-overlay' && previewImageID && hoveredPreviewImage && (
				<ImagePreviewOverlay
					previewImageID={previewImageID}
					image={hoveredPreviewImage}
					fullDataBase64={fullImages.get(previewImageID)?.data ?? null}
					mime={fullImages.get(previewImageID)?.mime}
					failed={failedImages.has(previewImageID)}
					notchHeight={notchHeight}
				/>
			)}
		</div>
	);
}
