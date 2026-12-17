import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { tokenizeUrls } from '../lib/url-tokens';

const START_DELAY_MS = 1_600;
const PIXELS_PER_SECOND = 24;
const END_PADDING_PX = 14;

export interface TickerTextProps {
	text: string;
	className?: string;
	onFinished?: () => void;
}

function prefersReducedMotion(): boolean {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
	try {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	} catch {
		return false;
	}
}

export function TickerText({ text, className, onFinished }: TickerTextProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const textRef = useRef<HTMLSpanElement>(null);
	const finishedRef = useRef(false);
	const linkPointerDownRef = useRef<{ x: number; y: number } | null>(null);
	const onFinishedRef = useRef(onFinished);
	useEffect(() => {
		onFinishedRef.current = onFinished;
	}, [onFinished]);

	const [overflowPx, setOverflowPx] = useState<number | null>(null);
	const [scrolling, setScrolling] = useState(false);
	const [reduced] = useState(prefersReducedMotion);

	useLayoutEffect(() => {
		finishedRef.current = false;
		setScrolling(false);
		const container = containerRef.current;
		const span = textRef.current;
		const overflow = container && span ? span.scrollWidth - container.clientWidth : 0;
		const measured = overflow > 0 ? overflow : null;
		setOverflowPx(measured);

		const willAnimate = measured !== null && !reduced;
		if (!willAnimate) {
			finishedRef.current = true;
			onFinishedRef.current?.();
		}
	}, [text, reduced]);

	const overflowing = overflowPx !== null;
	const willAnimate = overflowing && !reduced;

	useEffect(() => {
		if (!willAnimate) return;
		const startTimer = setTimeout(() => setScrolling(true), START_DELAY_MS);
		return () => clearTimeout(startTimer);
	}, [willAnimate, text]);

	useEffect(() => {
		if (!scrolling || overflowPx === null) return;
		const durationMs = ((overflowPx + END_PADDING_PX) / PIXELS_PER_SECOND) * 1000;
		const doneTimer = setTimeout(() => {
			if (finishedRef.current) return;
			finishedRef.current = true;
			onFinishedRef.current?.();
		}, durationMs);
		return () => clearTimeout(doneTimer);
	}, [scrolling, overflowPx]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container || typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(() => {
			const span = textRef.current;
			if (!span) return;
			const overflow = span.scrollWidth - container.clientWidth;
			const next = overflow > 0 ? overflow : null;
			setOverflowPx((prev) => (prev === next ? prev : next));
		});
		observer.observe(container);
		return () => observer.disconnect();
	}, []);

	const offsetPx = scrolling && overflowPx !== null ? overflowPx + END_PADDING_PX : 0;
	const durationS = overflowPx !== null ? (overflowPx + END_PADDING_PX) / PIXELS_PER_SECOND : 0;
	const tokens = useMemo(() => tokenizeUrls(text), [text]);
	const hasUrls = tokens.some((token) => token.type === 'url');

	function handleLinkClick(url: string, e: MouseEvent<HTMLAnchorElement>) {
		e.preventDefault();
		e.stopPropagation();
		const down = linkPointerDownRef.current;
		linkPointerDownRef.current = null;
		const movedPx = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 0;
		const selection = typeof window !== 'undefined' ? window.getSelection?.() : null;
		const hasSelection = !!selection && selection.toString().length > 0;
		if (movedPx > 6 || hasSelection) return;
		void window.electronAPI?.openExternalUrl(url);
	}

	const classes = ['ticker'];
	if (className) classes.push(className);
	if (overflowing) classes.push('ticker-overflowing');
	if (willAnimate) classes.push('ticker-scrolling');
	if (scrolling) classes.push('ticker-moving');
	if (overflowing && reduced) classes.push('ticker-static-truncated');

	return (
		<div ref={containerRef} className={classes.join(' ')} data-testid="ticker">
			<span
				ref={textRef}
				className="ticker-text"
				style={
					willAnimate
						? { transform: `translateX(-${offsetPx}px)`, transitionDuration: `${durationS}s` }
						: undefined
				}
			>
				{hasUrls
					? tokens.map((token, idx) =>
							token.type === 'url' ? (
								<a
									key={idx}
									href={token.url}
									className="message-link"
									onPointerDown={(e) => {
										linkPointerDownRef.current = { x: e.clientX, y: e.clientY };
									}}
									onClick={(e) => handleLinkClick(token.url, e)}
								>
									{token.url}
								</a>
							) : (
								token.text
							),
						)
					: text}
			</span>
		</div>
	);
}

export default TickerText;
