const MODIFIER_TOKENS = new Set(['Ctrl', 'Alt', 'Shift', 'Super']);

const MAIN_KEY_PATTERN =
	/^([A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Tab|Backspace|Delete|Insert|Return|Enter|Escape|Up|Down|Left|Right|Home|End|PageUp|PageDown|[`~!@#$%^&*()\-_=+[\]{}\\|;:'",.<>/?])$/;

const STRONG_MODIFIER_TOKENS = new Set(['Ctrl', 'Alt', 'Super']);

export function isValidAccelerator(accelerator: unknown): accelerator is string {
	if (typeof accelerator !== 'string') return false;
	const trimmed = accelerator.trim();
	if (trimmed.length === 0) return false;

	const parts = trimmed.split('+').map((part) => part.trim());
	if (parts.some((part) => part.length === 0)) return false;
	if (parts.length < 2) return false;

	const mainKey = parts[parts.length - 1];
	const modifierParts = parts.slice(0, -1);

	if (modifierParts.length === 0) return false;
	if (!modifierParts.every((part) => MODIFIER_TOKENS.has(part))) return false;
	if (!modifierParts.some((part) => STRONG_MODIFIER_TOKENS.has(part))) return false;
	if (new Set(modifierParts).size !== modifierParts.length) return false;
	if (MODIFIER_TOKENS.has(mainKey)) return false;

	return MAIN_KEY_PATTERN.test(mainKey);
}

export const DEFAULT_PALETTE_HOTKEY = 'Ctrl+Shift+M';

export function formatAcceleratorLabel(accelerator: string): string {
	return accelerator.split('+').join(' + ');
}
