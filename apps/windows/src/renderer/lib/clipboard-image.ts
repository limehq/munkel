const IMAGE_TYPE_PATTERN = /^image\//;

export function clipboardEventHasImage(e: { clipboardData: DataTransfer | null }): boolean {
	const types = e.clipboardData?.types;
	if (!types) return false;
	return Array.from(types).some((type) => IMAGE_TYPE_PATTERN.test(type));
}

export async function pasteClipboardImage(): Promise<string | null> {
	try {
		return (await window.electronAPI.saveClipboardImage()) ?? null;
	} catch (err) {
		console.error('[clipboard-image] paste failed', err);
		return null;
	}
}
