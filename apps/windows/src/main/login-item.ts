export interface LoginItemApp {
	readonly isPackaged: boolean;
	setLoginItemSettings(settings: { openAtLogin: boolean }): void;
}

export interface LaunchAtLoginStore {
	patch(fields: { launchAtLogin: boolean }): void;
}

export function applyLaunchAtLogin(app: LoginItemApp, enabled: boolean): boolean {
	if (!app.isPackaged) {
		console.log(
			`[munkel] dev build — skipping OS launch-at-login registration (openAtLogin=${enabled} preference persisted only)`,
		);
		return true;
	}
	try {
		app.setLoginItemSettings({ openAtLogin: enabled });
		return true;
	} catch (err) {
		console.error('[munkel] failed to set launch-at-login:', err);
		return false;
	}
}

export function setLaunchAtLoginPreference(
	app: LoginItemApp,
	store: LaunchAtLoginStore,
	enabled: unknown,
): boolean {
	const value = !!enabled;
	const ok = applyLaunchAtLogin(app, value);
	if (ok) store.patch({ launchAtLogin: value });
	return ok;
}
