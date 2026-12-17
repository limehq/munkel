export interface GlobalShortcutApi {
	register(accelerator: string, callback: () => void): boolean;
	unregister(accelerator: string): void;
}

const HOVER_COPY_IDLE_MS = 15_000;

interface HoverCopyController {
	setActive(active: boolean): boolean;
	readonly isActive: boolean;
	dispose(): void;
}

const HOVER_COPY_REARM_COOLDOWN_MS = 300;

export function createHoverCopyController(
	onTrigger: () => void,
	api: GlobalShortcutApi,
	options: {
		idleMs?: number;
		canArm?: () => boolean;
		rearmCooldownMs?: number;
		now?: () => number;
	} = {},
): HoverCopyController {
	const idleMs = options.idleMs ?? HOVER_COPY_IDLE_MS;
	const rearmCooldownMs = options.rearmCooldownMs ?? HOVER_COPY_REARM_COOLDOWN_MS;
	const now = options.now ?? (() => performance.now());
	const canArm = options.canArm ?? (() => true);
	let active = false;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	let rearmBlockedUntil: number | null = null;

	function clearIdleTimer(): void {
		if (idleTimer !== null) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
	}

	function disarm(): void {
		clearIdleTimer();
		if (!active) return;
		api.unregister('C');
		active = false;
	}

	function restartIdleTimer(): void {
		clearIdleTimer();
		idleTimer = setTimeout(disarm, idleMs);
	}

	return {
		get isActive() {
			return active;
		},
		setActive(next: boolean): boolean {
			if (!next) {
				rearmBlockedUntil = now() + rearmCooldownMs;
				disarm();
				return true;
			}
			if (active) {
				restartIdleTimer();
				return true;
			}
			if (!canArm() || (rearmBlockedUntil !== null && now() < rearmBlockedUntil)) {
				return true;
			}
			const ok = api.register('C', () => {
				restartIdleTimer();
				onTrigger();
			});
			if (!ok) {
				console.warn('[munkel] failed to register hover-copy "C" global shortcut — feature disabled');
				return false;
			}
			active = true;
			rearmBlockedUntil = null;
			restartIdleTimer();
			return true;
		},
		dispose(): void {
			disarm();
		},
	};
}

export interface HoverCopyWindowLike {
	on(event: 'hide', listener: () => void): unknown;
	off(event: 'hide', listener: () => void): unknown;
	webContents: {
		on(event: 'render-process-gone' | 'destroyed', listener: () => void): unknown;
		off(event: 'render-process-gone' | 'destroyed', listener: () => void): unknown;
	};
}

const wiredWindows = new WeakSet<HoverCopyWindowLike>();

export function wireHoverCopyDisarm(controller: HoverCopyController, win: HoverCopyWindowLike): () => void {
	if (wiredWindows.has(win)) {
		console.warn('[munkel] wireHoverCopyDisarm called twice for the same window — ignoring duplicate wire');
		return () => {};
	}
	wiredWindows.add(win);
	const disarm = () => controller.setActive(false);
	win.on('hide', disarm);
	win.webContents.on('render-process-gone', disarm);
	win.webContents.on('destroyed', disarm);
	return () => {
		wiredWindows.delete(win);
		win.off('hide', disarm);
		win.webContents.off('render-process-gone', disarm);
		win.webContents.off('destroyed', disarm);
	};
}

export function handleNotchSetInteractive(controller: HoverCopyController | null, interactive: boolean): void {
	if (!interactive) controller?.setActive(false);
}
