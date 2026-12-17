export class FakeTimers {
	private now = 0;
	private nextId = 1000;
	private timers = new Map<
		number,
		{ fn: () => void; time: number; delay: number; repeat: boolean }
	>();
	private original = {
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
		Date_now: Date.now,
	};

	install() {
		globalThis.setTimeout = ((fn: () => void, delay = 0) =>
			this.add(fn, delay, false)) as typeof globalThis.setTimeout;
		globalThis.clearTimeout = ((id: number | undefined) => this.remove(id)) as typeof globalThis.clearTimeout;
		globalThis.setInterval = ((fn: () => void, delay = 0) =>
			this.add(fn, delay, true)) as typeof globalThis.setInterval;
		globalThis.clearInterval = ((id: number | undefined) => this.remove(id)) as typeof globalThis.clearInterval;
		Date.now = () => this.now;
	}

	restore() {
		globalThis.setTimeout = this.original.setTimeout;
		globalThis.clearTimeout = this.original.clearTimeout;
		globalThis.setInterval = this.original.setInterval;
		globalThis.clearInterval = this.original.clearInterval;
		Date.now = this.original.Date_now;
	}

	advance(ms: number) {
		const targetNow = ms > 0 ? this.now + ms : this.now;
		this.runDue(targetNow);
		this.now = targetNow;
	}

	private add(fn: () => void, delay: number, repeat: boolean): number {
		const id = this.nextId++;
		this.timers.set(id, { fn, time: this.now + delay, delay, repeat });
		return id;
	}

	private remove(id: number | undefined) {
		if (id !== undefined) {
			this.timers.delete(id);
		}
	}

	private runDue(targetNow: number) {
		while (true) {
			let nextEntry: [number, { fn: () => void; time: number; delay: number; repeat: boolean }] | null = null;
			for (const entry of this.timers.entries()) {
				if (entry[1].time > targetNow) continue;
				if (!nextEntry || entry[1].time < nextEntry[1].time) {
					nextEntry = entry;
				}
			}
			if (!nextEntry) break;
			const [id, timer] = nextEntry;
			if (timer.time > this.now) {
				this.now = timer.time;
			}
			if (timer.repeat) {
				timer.time += timer.delay > 0 ? timer.delay : 1;
			} else {
				this.timers.delete(id);
			}
			timer.fn();
		}
	}
}
