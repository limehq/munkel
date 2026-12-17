import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import type { NativeImage, Tray } from 'electron';
import type { UpdatePhase } from '../../shared/types';
import { isUpdateBadgePhase, setTrayUpdateBadge, type TrayDeps } from '../tray';

function createTrayDeps(createdIcons: string[]): Pick<TrayDeps, 'nativeImage' | 'existsSync'> {
	return {
		nativeImage: {
			createFromPath: (iconPath: string) => {
				createdIcons.push(iconPath);
				return { isEmpty: () => false, path: iconPath } as unknown as NativeImage;
			},
		},
		existsSync: (filePath: string) => fs.existsSync(filePath.replace(/src[/\\]assets/, 'assets')),
	};
}

describe('tray update badge (M3)', () => {
	it('flags available, downloaded, and confirm phases as badge-worthy', () => {
		const badgePhases: UpdatePhase[] = ['available', 'downloaded', 'confirm'];
		const nonBadgePhases: UpdatePhase[] = ['idle', 'checking', 'downloading', 'error'];

		for (const phase of badgePhases) {
			expect(isUpdateBadgePhase(phase)).toBe(true);
		}
		for (const phase of nonBadgePhases) {
			expect(isUpdateBadgePhase(phase)).toBe(false);
		}
	});

	it('switches between badged and unbadged tray icons only when badge state changes', () => {
		const createdIcons: string[] = [];
		const deps = createTrayDeps(createdIcons);
		const setImages: unknown[] = [];
		const tray = {
			isDestroyed: () => false,
			setImage: (img: unknown) => setImages.push(img),
		} as unknown as Tray;

		setTrayUpdateBadge(tray, 'available', deps);
		expect(setImages).toHaveLength(1);
		expect((setImages[0] as { path: string }).path).toMatch(/tray-icon-badge/);

		setTrayUpdateBadge(tray, 'downloaded', deps);
		expect(setImages).toHaveLength(1);

		setTrayUpdateBadge(tray, 'idle', deps);
		expect(setImages).toHaveLength(2);
		expect((setImages[1] as { path: string }).path).not.toMatch(/tray-icon-badge/);
	});

	it('is a no-op for null or destroyed trays', () => {
		const deps = createTrayDeps([]);
		const setImages: unknown[] = [];
		const destroyedTray = {
			isDestroyed: () => true,
			setImage: (img: unknown) => setImages.push(img),
		} as unknown as Tray;

		setTrayUpdateBadge(null, 'available', deps);
		setTrayUpdateBadge(destroyedTray, 'available', deps);
		expect(setImages).toHaveLength(0);
	});
});
