export interface ContentProtectionWindow {
	isDestroyed(): boolean;
	setContentProtection(enable: boolean): void;
}

export function applyContentProtection(
	windows: ReadonlyArray<ContentProtectionWindow | null | undefined>,
	allowInScreenshots: boolean,
): void {
	const protect = !allowInScreenshots;
	for (const win of windows) {
		if (!win || win.isDestroyed()) continue;
		try {
			win.setContentProtection(protect);
		} catch (err) {
			console.error('[munkel] setContentProtection failed:', err);
		}
	}
}
