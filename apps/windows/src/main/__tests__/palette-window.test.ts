import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { BrowserWindow } from 'electron';
import { FakeTimers } from '../../test-support/fake-timers';
import { showPalette, hidePalette, getPalettePosition, positionPaletteWindow, type PaletteWindowDeps } from '../palette-window';

const mockDisplay = {
	id: 1,
	workArea: { x: 0, y: 0, width: 1920, height: 1040 },
};

const secondaryDisplay = {
	id: 2,
	workArea: { x: 1920, y: 40, width: 2560, height: 1400 },
};

const paletteDeps: Pick<PaletteWindowDeps, 'screen'> = {
	screen: {
		getPrimaryDisplay: () => mockDisplay,
		getDisplayNearestPoint: () => mockDisplay,
		getAllDisplays: () => [mockDisplay, secondaryDisplay],
	},
};

function createMockPaletteWindow() {
	const calls: string[] = [];
	let destroyed = false;
	return {
		calls,
		setDestroyed(value: boolean) {
			destroyed = value;
		},
		isDestroyed: () => destroyed,
		show: () => calls.push('show'),
		focus: () => calls.push('focus'),
		hide: () => calls.push('hide'),
		webContents: {
			send: (channel: string) => calls.push(`send:${channel}`),
		},
	};
}

describe('palette-window', () => {
	let timers: FakeTimers;

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
	});

	afterEach(() => {
		timers.restore();
	});

	it('showPalette cancels pendingPaletteHide so a rapid reopen is not hidden', () => {
		const win = createMockPaletteWindow();

		hidePalette(win as unknown as BrowserWindow);
		timers.advance(75);
		showPalette(win as unknown as BrowserWindow);
		timers.advance(500);

		expect(win.calls).toEqual(['send:palette-hide', 'show', 'focus', 'send:palette-show']);
	});

	it('hidePalette hides the window after 150ms when still alive', () => {
		const win = createMockPaletteWindow();

		hidePalette(win as unknown as BrowserWindow);
		expect(win.calls).toEqual(['send:palette-hide']);

		timers.advance(149);
		expect(win.calls).toEqual(['send:palette-hide']);

		timers.advance(1);
		expect(win.calls).toEqual(['send:palette-hide', 'hide']);
	});

	it('hidePalette skips hide when window is destroyed before timer fires', () => {
		const win = createMockPaletteWindow();

		hidePalette(win as unknown as BrowserWindow);
		win.setDestroyed(true);
		timers.advance(200);

		expect(win.calls).toEqual(['send:palette-hide']);
	});

	it('showPalette and hidePalette are no-ops for null or already-destroyed windows', () => {
		const win = createMockPaletteWindow();
		win.setDestroyed(true);

		showPalette(null);
		hidePalette(null);
		showPalette(win as unknown as BrowserWindow);
		hidePalette(win as unknown as BrowserWindow);
		timers.advance(200);

		expect(win.calls).toEqual([]);
	});

	it('getPalettePosition centers 640x440 inside display.workArea', () => {
		expect(getPalettePosition(mockDisplay)).toEqual({
			x: Math.round(0 + (1920 - 640) / 2),
			y: Math.round(0 + (1040 - 440) / 2),
		});
		expect(getPalettePosition(secondaryDisplay)).toEqual({
			x: Math.round(1920 + (2560 - 640) / 2),
			y: Math.round(40 + (1400 - 440) / 2),
		});
	});

	it('positionPaletteWindow places the window on the preferred display or ignores null/destroyed windows', () => {
		const positions: Array<[number, number]> = [];
		let destroyed = false;
		const win = {
			isDestroyed: () => destroyed,
			setPosition: (x: number, y: number) => positions.push([x, y]),
		};

		positionPaletteWindow(win as unknown as BrowserWindow, 2, paletteDeps);
		expect(positions).toEqual([[Math.round(1920 + (2560 - 640) / 2), Math.round(40 + (1400 - 440) / 2)]]);

		destroyed = true;
		positionPaletteWindow(win as unknown as BrowserWindow, 1, paletteDeps);
		positionPaletteWindow(null, 1, paletteDeps);
		expect(positions).toHaveLength(1);
	});
});
