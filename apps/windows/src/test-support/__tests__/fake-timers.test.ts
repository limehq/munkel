import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { FakeTimers } from '../fake-timers';

describe('FakeTimers', () => {
	let timers: FakeTimers;

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
	});

	afterEach(() => {
		timers.restore();
	});

	it('advances step-by-step for cascading setTimeout chains within a single advance()', () => {
		const log: Array<{ step: string; now: number }> = [];

		setTimeout(() => {
			log.push({ step: 'first', now: Date.now() });
			setTimeout(() => {
				log.push({ step: 'second', now: Date.now() });
				setTimeout(() => {
					log.push({ step: 'third', now: Date.now() });
				}, 25);
			}, 50);
		}, 100);

		timers.advance(200);

		expect(log).toEqual([
			{ step: 'first', now: 100 },
			{ step: 'second', now: 150 },
			{ step: 'third', now: 175 },
		]);
		expect(Date.now()).toBe(200);
	});

	it('fires repeating setInterval multiple times across one advance() and stops after clearInterval', () => {
		const ticks: number[] = [];
		const id = setInterval(() => {
			ticks.push(Date.now());
		}, 100);

		timers.advance(350);
		expect(ticks).toEqual([100, 200, 300]);
		expect(Date.now()).toBe(350);

		clearInterval(id);
		timers.advance(300);
		expect(ticks).toEqual([100, 200, 300]);
	});

	it('fires an interval scheduled by an earlier timeout within the same advance()', () => {
		const ticks: number[] = [];
		let intervalId: ReturnType<typeof setInterval> | undefined;

		setTimeout(() => {
			intervalId = setInterval(() => {
				ticks.push(Date.now());
			}, 40);
		}, 10);

		timers.advance(100);
		expect(ticks).toEqual([50, 90]);
		if (intervalId !== undefined) clearInterval(intervalId);
	});
});
