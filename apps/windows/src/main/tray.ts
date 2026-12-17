import type { Menu, MenuItemConstructorOptions, NativeImage, Tray } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { debugTray } from './logger';
import type { UpdatePhase } from '../shared/types';

export interface TrayDeps {
	nativeImage: { createFromPath: (imagePath: string) => NativeImage };
	createTray: (image: NativeImage) => Tray;
	buildMenuFromTemplate: (template: MenuItemConstructorOptions[]) => Menu;
	existsSync?: (filePath: string) => boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface TrayHandlers {
	toggleMenu: () => void;
	showPalette: () => void;
	checkForUpdates: () => void;
	quit: () => void;
	toggleFakeNotchInjector?: () => void;
	fakeNotchInjectorRunning?: () => boolean;
}

const trayBadgeState = new WeakMap<Tray, boolean>();

export function isUpdateBadgePhase(phase: UpdatePhase): boolean {
	return phase === 'available' || phase === 'downloaded' || phase === 'confirm';
}

function loadTrayIcon(
	badged = false,
	deps: Pick<TrayDeps, 'nativeImage' | 'existsSync'>,
): NativeImage {
	const assetDir = path.join(__dirname, '../assets');
	const hasFile = deps.existsSync ?? fs.existsSync;
	const nativeImg = deps.nativeImage;
	const candidates = badged
		? [
				path.join(assetDir, 'tray-icon-badge-32.png'),
				path.join(assetDir, 'tray-icon-badge-24.png'),
				path.join(assetDir, 'tray-icon-badge.png'),
				path.join(assetDir, 'tray-icon-32.png'),
				path.join(assetDir, 'tray-icon-24.png'),
				path.join(assetDir, 'tray-icon.png'),
			]
		: [
				path.join(assetDir, 'tray-icon-32.png'),
				path.join(assetDir, 'tray-icon-24.png'),
				path.join(assetDir, 'tray-icon.png'),
			];
	for (const iconPath of candidates) {
		if (hasFile(iconPath)) {
			const icon = nativeImg.createFromPath(iconPath);
			if (!icon.isEmpty()) return icon;
		}
	}
	throw new Error('No usable tray icon found in ' + assetDir);
}

export function setTrayUpdateBadge(
	tray: Tray | null,
	phase: UpdatePhase,
	deps: Pick<TrayDeps, 'nativeImage' | 'existsSync'>,
): void {
	if (!tray || tray.isDestroyed()) return;
	const badged = isUpdateBadgePhase(phase);
	if (trayBadgeState.get(tray) === badged) return;
	tray.setImage(loadTrayIcon(badged, deps));
	trayBadgeState.set(tray, badged);
}

function buildTrayMenuTemplate(handlers: TrayHandlers, rebuild: () => void): Electron.MenuItemConstructorOptions[] {
	const items: Electron.MenuItemConstructorOptions[] = [
		{ label: 'Show Menu', click: handlers.toggleMenu },
		{ label: 'Quick send…', click: handlers.showPalette },
		{ label: 'Check for Updates…', click: handlers.checkForUpdates },
	];

	if (handlers.toggleFakeNotchInjector) {
		items.push(
			{ type: 'separator' },
			{
				label: 'Inject fake notch messages',
				type: 'checkbox',
				checked: handlers.fakeNotchInjectorRunning?.() ?? false,
				click: () => {
					handlers.toggleFakeNotchInjector?.();
					rebuild();
				},
			},
		);
	}

	items.push({ type: 'separator' }, { label: 'Quit', click: handlers.quit });
	return items;
}

function rebuildTrayMenu(
	tray: Tray,
	handlers: TrayHandlers,
	deps: Pick<TrayDeps, 'buildMenuFromTemplate'>,
): void {
	if (process.platform === 'win32') {
		return;
	}
	const buildMenu = deps.buildMenuFromTemplate;
	const rebuild = () => rebuildTrayMenu(tray, handlers, deps);
	tray.setContextMenu(buildMenu(buildTrayMenuTemplate(handlers, rebuild)));
}

export function createTray(handlers: TrayHandlers, deps: TrayDeps): Tray {
	const icon = loadTrayIcon(false, deps);
	const tray = deps.createTray(icon);
	trayBadgeState.set(tray, false);

	tray.setToolTip('Munkel');
	tray.on('click', () => {
		debugTray('click fired');
		handlers.toggleMenu();
	});
	tray.on('double-click', () => {
		debugTray('double-click fired');
		handlers.toggleMenu();
	});

	if (process.platform !== 'win32') {
		rebuildTrayMenu(tray, handlers, deps);
	} else {
		const buildMenu = deps.buildMenuFromTemplate;
		tray.on('right-click', (_event, bounds) => {
			debugTray('right-click fired');
			const rebuild = () => {
			};
			const menu = buildMenu(buildTrayMenuTemplate(handlers, rebuild));
			tray.popUpContextMenu(menu, bounds);
		});
	}

	return tray;
}
