import { useCallback, useEffect, useRef, useState } from 'react';
import {
	NOTCH_FULL_MS,
	NOTCH_HISTORY_MS,
	NOTCH_RETRACT_AT_MS,
	notchPhaseForElapsed,
	type NotchPhase,
} from './notch-phase';
import { pruneNotchHistory } from './prune-notch-history';
import { insertNotchEntry } from './notch-order';
import { copyAvifBase64ToClipboardAsPng } from './copy-image-to-clipboard';
import type { NotchMessage } from '../../shared/types';

export interface NotchHistoryEntry extends NotchMessage {
	id: string;
}

export type NotchUiState = 'collapsed' | 'open';

const HOVER_LEAVE_DELAY_MS = 150;
export const HOVER_CEILING_MS = 8_000;
const EMPTY_HIDE_DELAY_MS = 350;
const COPY_FEEDBACK_MS = 1_500;
const PRUNE_INTERVAL_MS = 1_000;

let notchIdCounter = 0;

function nextNotchId(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${notchIdCounter++}`;
}

export interface UseNotchLifecycleReturn {
	history: NotchHistoryEntry[];
	newest: NotchHistoryEntry | null;
	phase: NotchPhase;
	ui: NotchUiState;
	reopening: boolean;
	replyOpen: boolean;
	replyingTo: string | null;
	copiedId: string | null;
	unread: boolean;
	openReply: (entry: NotchHistoryEntry) => void;
	closeReply: () => void;
	onNotchMessage: (message: NotchMessage) => void;
	appendOwnMessage: (message: NotchMessage) => void;
	copyText: (entry: NotchHistoryEntry, fullImageBase64?: string, fullImageMime?: string) => void;
	scheduleHoverLeave: () => void;
	cancelHoverLeave: () => void;
	reopenFromHoverTarget: () => void;
}

export function useNotchLifecycle(options?: { onNotchHide?: () => void }): UseNotchLifecycleReturn {
	const [history, setHistory] = useState<NotchHistoryEntry[]>([]);
	const [phase, setPhase] = useState<NotchPhase>('retracted');
	const [ui, setUi] = useState<NotchUiState>('collapsed');
	const [replyingTo, setReplyingTo] = useState<string | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [interacted, setInteracted] = useState(false);

	const phaseTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
	const freshNewestIdRef = useRef<string | null>(null);
	const leaveHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pointerInsideRef = useRef(false);
	const leaveSuppressedRef = useRef(false);
	const historyRef = useRef(history);
	historyRef.current = history;
	const replyingToRef = useRef(replyingTo);
	replyingToRef.current = replyingTo;

	const newest = history.find((entry) => !entry.isOwn || !entry.silent) ?? null;
	const reopening = ui === 'open';
	const replyOpen = replyingTo !== null;
	const unread = phase === 'retracted' && !!newest && !interacted;

	const cancelHoverLeave = useCallback(() => {
		pointerInsideRef.current = true;
		leaveSuppressedRef.current = false;
		if (leaveHoverTimer.current) {
			clearTimeout(leaveHoverTimer.current);
			leaveHoverTimer.current = null;
		}
	}, []);

	const collapseUiSoon = useCallback(() => {
		if (leaveHoverTimer.current) {
			clearTimeout(leaveHoverTimer.current);
		}
		leaveHoverTimer.current = setTimeout(() => {
			setUi('collapsed');
			leaveHoverTimer.current = null;
		}, HOVER_LEAVE_DELAY_MS);
	}, []);

	const scheduleHoverLeave = useCallback(() => {
		pointerInsideRef.current = false;
		if (replyOpen) {
			leaveSuppressedRef.current = true;
			return;
		}
		leaveSuppressedRef.current = false;
		collapseUiSoon();
	}, [replyOpen, collapseUiSoon]);

	const reopenFromHoverTarget = useCallback(() => {
		if (history.length === 0) return;
		cancelHoverLeave();
		setUi('open');
		setInteracted(true);
	}, [history.length, cancelHoverLeave]);

	const openReply = useCallback((entry: NotchHistoryEntry) => {
		replyingToRef.current = entry.id;
		setReplyingTo(entry.id);
		setInteracted(true);
	}, []);

	const closeReply = useCallback(() => {
		replyingToRef.current = null;
		setReplyingTo(null);
		if (leaveSuppressedRef.current && !pointerInsideRef.current) {
			leaveSuppressedRef.current = false;
			collapseUiSoon();
		} else {
			leaveSuppressedRef.current = false;
		}
	}, [collapseUiSoon]);

	const copyText = useCallback(
		(entry: NotchHistoryEntry, fullImageBase64?: string, fullImageMime?: string) => {
			setInteracted(true);
			if (fullImageBase64) {
				void copyAvifBase64ToClipboardAsPng(fullImageBase64, fullImageMime).catch(() => {
					void Promise.resolve(navigator.clipboard.writeText(entry.text)).catch(() => {});
				});
			} else {
				void Promise.resolve(navigator.clipboard.writeText(entry.text)).catch(() => {});
			}
			setCopiedId(entry.id);
		},
		[],
	);

	const makeHistoryEntry = useCallback((message: NotchMessage): NotchHistoryEntry => {
		return {
			...message,
			id: nextNotchId(),
			receivedAt: message.receivedAt ?? new Date().toISOString(),
		};
	}, []);

	const appendHistory = useCallback((entry: NotchHistoryEntry): NotchHistoryEntry[] => {
		const next = pruneNotchHistory(insertNotchEntry(historyRef.current, entry), Date.now(), NOTCH_HISTORY_MS);
		historyRef.current = next;
		setHistory(next);
		return next;
	}, []);

	const appendOwnMessage = useCallback((message: NotchMessage) => {
		appendHistory({ ...makeHistoryEntry(message), isOwn: true });
	}, [appendHistory, makeHistoryEntry]);

	const onNotchMessage = useCallback((message: NotchMessage) => {
		const entry = makeHistoryEntry(message.isOwn ? { ...message, isOwn: true } : message);
		const next = appendHistory(entry);
		if (entry.isOwn && entry.silent) return;
		if (next.find((e) => !e.isOwn || !e.silent)?.id !== entry.id) return;
		freshNewestIdRef.current = entry.id;
		if (replyingToRef.current === null) {
			if (leaveHoverTimer.current) {
				clearTimeout(leaveHoverTimer.current);
				leaveHoverTimer.current = null;
			}
			leaveSuppressedRef.current = false;
			pointerInsideRef.current = false;
			setUi('collapsed');
		}
		setInteracted(false);
	}, [appendHistory, makeHistoryEntry]);

	useEffect(() => {
		phaseTimers.current.forEach(clearTimeout);
		phaseTimers.current = [];

		if (!newest) {
			setPhase('retracted');
			return;
		}

		const fromFreshMessage = freshNewestIdRef.current === newest.id;
		if (fromFreshMessage) freshNewestIdRef.current = null;

		if (fromFreshMessage) {
			if (newest.silent) {
				setPhase('peek');
				const retractTimer = setTimeout(() => setPhase('retracted'), NOTCH_RETRACT_AT_MS - NOTCH_FULL_MS);
				phaseTimers.current = [retractTimer];
			} else {
				setPhase('full');
				const fullTimer = setTimeout(() => setPhase('peek'), NOTCH_FULL_MS);
				const retractTimer = setTimeout(() => setPhase('retracted'), NOTCH_RETRACT_AT_MS);
				phaseTimers.current = [fullTimer, retractTimer];
			}
		} else {
			const elapsed = Math.max(0, Date.now() - Date.parse(newest.receivedAt));
			if (newest.silent) {
				const peekDuration = NOTCH_RETRACT_AT_MS - NOTCH_FULL_MS;
				if (elapsed < peekDuration) {
					setPhase('peek');
					phaseTimers.current = [setTimeout(() => setPhase('retracted'), peekDuration - elapsed)];
				} else {
					setPhase('retracted');
				}
			} else {
				const seeded = notchPhaseForElapsed(elapsed);
				setPhase(seeded);
				if (seeded === 'full') {
					const peekIn = NOTCH_FULL_MS - elapsed;
					const retractIn = NOTCH_RETRACT_AT_MS - elapsed;
					phaseTimers.current = [
						setTimeout(() => setPhase('peek'), peekIn),
						setTimeout(() => setPhase('retracted'), retractIn),
					];
				} else if (seeded === 'peek') {
					const retractIn = NOTCH_RETRACT_AT_MS - elapsed;
					phaseTimers.current = [setTimeout(() => setPhase('retracted'), retractIn)];
				}
			}
		}

		return () => {
			phaseTimers.current.forEach(clearTimeout);
			phaseTimers.current = [];
		};
	}, [newest?.id]);

	useEffect(() => {
		const pruneTimer = setInterval(() => {
			setHistory((current) => {
				const pruned = pruneNotchHistory(current, Date.now(), NOTCH_HISTORY_MS);
				return pruned.length === current.length ? current : pruned;
			});
		}, PRUNE_INTERVAL_MS);
		return () => clearInterval(pruneTimer);
	}, []);

	useEffect(() => {
		const removeShow = window.electronAPI.onNotchShow(() => {
			cancelHoverLeave();
		});
		const removeHide = window.electronAPI.onNotchHide(() => {
			leaveSuppressedRef.current = false;
			pointerInsideRef.current = false;
			setUi('collapsed');
			closeReply();
			options?.onNotchHide?.();
		});
		const removeReopen = window.electronAPI.onNotchReopen(() => {
			if (historyRef.current.length > 0) {
				cancelHoverLeave();
				setUi('open');
				setInteracted(true);
			}
		});
		return () => {
			removeShow();
			removeHide();
			removeReopen();
		};
	}, [cancelHoverLeave, closeReply, options?.onNotchHide]);

	useEffect(() => {
		if (history.length === 0) {
			setUi('collapsed');
		}
	}, [history.length]);

	useEffect(() => {
		const interactive = !!newest && (phase === 'full' || ui !== 'collapsed' || replyOpen);
		void window.electronAPI.notchSetInteractive(interactive);
	}, [newest?.id, phase, ui, replyOpen]);

	useEffect(() => {
		if (ui === 'collapsed' || replyOpen) return;
		if (phase !== 'peek' && phase !== 'retracted') return;
		const ceiling = setTimeout(() => {
			setUi('collapsed');
		}, HOVER_CEILING_MS);
		return () => clearTimeout(ceiling);
	}, [ui, replyOpen, phase]);

	useEffect(() => {
		if (history.length > 0) return;
		const emptyTimer = setTimeout(() => {
			void window.electronAPI.notchEmpty();
		}, EMPTY_HIDE_DELAY_MS);
		return () => clearTimeout(emptyTimer);
	}, [history.length]);

	useEffect(() => {
		return () => {
			if (leaveHoverTimer.current) {
				clearTimeout(leaveHoverTimer.current);
				leaveHoverTimer.current = null;
			}
			if (copyFeedbackTimer.current) {
				clearTimeout(copyFeedbackTimer.current);
				copyFeedbackTimer.current = null;
			}
		};
	}, []);

	useEffect(() => {
		if (!copiedId) return;
		if (copyFeedbackTimer.current) {
			clearTimeout(copyFeedbackTimer.current);
		}
		copyFeedbackTimer.current = setTimeout(() => {
			setCopiedId(null);
			copyFeedbackTimer.current = null;
		}, COPY_FEEDBACK_MS);
		return () => {
			if (copyFeedbackTimer.current) {
				clearTimeout(copyFeedbackTimer.current);
			}
		};
	}, [copiedId]);

	return {
		history,
		newest,
		phase,
		ui,
		reopening,
		replyOpen,
		replyingTo,
		copiedId,
		unread,
		openReply,
		closeReply,
		onNotchMessage,
		appendOwnMessage,
		copyText,
		scheduleHoverLeave,
		cancelHoverLeave,
		reopenFromHoverTarget,
	};
}
