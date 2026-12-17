import { DEFAULT_PALETTE_HOTKEY, isValidAccelerator } from '../shared/accelerator';

export { isValidAccelerator };

export interface GlobalShortcutApi {
	register(accelerator: string, callback: () => void): boolean;
	unregister(accelerator: string): void;
}

export interface PaletteHotkeyResult {
	ok: boolean;
	accelerator: string | null;
	error?: 'invalid-accelerator' | 'registration-failed' | 'rollback-failed';
}

export function registerPaletteHotkey(api: GlobalShortcutApi, accelerator: string, callback: () => void): boolean {
	const ok = api.register(accelerator, callback);
	if (!ok) {
		console.warn(`[munkel] failed to register palette hotkey "${accelerator}"`);
	}
	return ok;
}

export function rebindPaletteHotkey(
	api: GlobalShortcutApi,
	currentAccelerator: string | null,
	nextAccelerator: unknown,
	callback: () => void,
): PaletteHotkeyResult {
	if (!isValidAccelerator(nextAccelerator)) {
		return { ok: false, accelerator: currentAccelerator, error: 'invalid-accelerator' };
	}
	const next = nextAccelerator.trim();

	if (next === currentAccelerator) {
		return { ok: true, accelerator: currentAccelerator };
	}

	if (currentAccelerator !== null) {
		api.unregister(currentAccelerator);
	}
	const ok = api.register(next, callback);
	if (ok) {
		return { ok: true, accelerator: next };
	}

	if (currentAccelerator !== null && api.register(currentAccelerator, callback)) {
		console.warn(`[munkel] failed to register palette hotkey "${next}" — kept "${currentAccelerator}"`);
		return { ok: false, accelerator: currentAccelerator, error: 'registration-failed' };
	}

	const rollbackDescription =
		currentAccelerator === null
			? 'there was no previous binding to roll back to'
			: `rollback to "${currentAccelerator}" failed too`;
	if (
		DEFAULT_PALETTE_HOTKEY !== next &&
		DEFAULT_PALETTE_HOTKEY !== currentAccelerator &&
		api.register(DEFAULT_PALETTE_HOTKEY, callback)
	) {
		console.error(
			`[munkel] palette hotkey rebind to "${next}" failed and ${rollbackDescription} — healed to default "${DEFAULT_PALETTE_HOTKEY}"`,
		);
		return { ok: false, accelerator: DEFAULT_PALETTE_HOTKEY, error: 'rollback-failed' };
	}

	console.error(
		`[munkel] palette hotkey rebind to "${next}" failed and ${rollbackDescription} — hotkey is now unbound (a successful rebind will heal this)`,
	);
	return { ok: false, accelerator: null, error: 'rollback-failed' };
}
