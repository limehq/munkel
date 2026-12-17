import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { EventEmitter } from 'node:events';
import { MAX_INBOUND_FRAME_BYTES, RelayClient } from '../relay-client';
import type { ServerMessage } from '../../core';
import type WebSocket from 'ws';
import { FakeTimers } from '../../test-support/fake-timers';

class MockSocket extends EventEmitter {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;

	readyState = MockSocket.CONNECTING;
	sent: string[] = [];
	closed = false;
	terminated = false;

	constructor(public readonly url: string) {
		super();
	}

	open(): void {
		this.readyState = MockSocket.OPEN;
		this.emit('open');
	}

	receive(message: ServerMessage): void {
		this.emit('message', JSON.stringify(message));
	}

	send(data: string): void {
		this.sent.push(data);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.readyState = MockSocket.CLOSED;
		this.emit('close');
	}

	/**
	 * Real `ws` sockets expose `terminate()`; RelayClient calls it during
	 * connection-lost teardown. Modelled as a silent state change (no 'close'
	 * emit) so tests can exercise the "error without close" path precisely.
	 */
	terminate(): void {
		this.terminated = true;
		this.closed = true;
		this.readyState = MockSocket.CLOSED;
	}
}

describe('RelayClient', () => {
	let sockets: MockSocket[] = [];
	let client: RelayClient | null = null;
	let timers: FakeTimers;

	beforeEach(() => {
		sockets = [];
		timers = new FakeTimers();
		timers.install();
	});

	afterEach(() => {
		timers.restore();
		client?.disconnect();
		client = null;
		for (const socket of sockets) {
			socket.removeAllListeners();
		}
	});

	function createFactory() {
		return (url: string): WebSocket => {
			const socket = new MockSocket(url);
			sockets.push(socket);
			return socket as unknown as WebSocket;
		};
	}

	test('connects to the relay URL with group and member query params', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com/', 'abc123', 'member-1', {
			createWebSocket: factory,
		});
		client.connect();

		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe('wss://relay.example.com/ws?group=abc123&member=member-1');
	});

	test('emits frame events for incoming server messages', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const frames: ServerMessage[] = [];
		client.on('frame', (frame: ServerMessage) => frames.push(frame));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();
		sockets[0].receive({ type: 'pong' });

		expect(frames[0]).toEqual({ type: 'pong' });
	});

	test('send returns false when not connected and true when open', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		client.connect();
		expect(sockets).toHaveLength(1);

		expect(client.send({ type: 'ping' })).toBe(false);

		sockets[0].open();
		expect(client.send({ type: 'ping' })).toBe(true);
		expect(sockets[0].sent).toEqual(['{"type":"ping"}']);
	});

	test('reconnects with exponential backoff after an unexpected close', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const disconnectedEvents: unknown[] = [];
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();
		sockets[0].close();

		expect(disconnectedEvents).toHaveLength(1);
		timers.advance(1000);
		expect(sockets).toHaveLength(2);
	});

	test('reconnects after a socket error that is not followed by close (H-C)', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const errors: unknown[] = [];
		const disconnectedEvents: unknown[] = [];
		client.on('error', () => errors.push(true));
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();

		// Emit ONLY 'error' (no subsequent 'close'). The old code would stall
		// here with a dead socket and never retry.
		sockets[0].emit('error', new Error('ECONNRESET'));

		expect(errors).toHaveLength(1);
		expect(disconnectedEvents).toHaveLength(1);
		timers.advance(1000);
		expect(sockets).toHaveLength(2);
	});

	test('a following close after an error does not double-schedule a reconnect', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const disconnectedEvents: unknown[] = [];
		// An 'error' listener is required or EventEmitter rethrows the emit.
		client.on('error', () => {});
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();

		// Both events fire for the same socket; teardown must run once.
		sockets[0].emit('error', new Error('boom'));
		sockets[0].close();

		timers.advance(1000);
		expect(sockets).toHaveLength(2);
		// Exactly one reconnect socket, one disconnect event — no double retry.
		expect(sockets.length).toBe(2);
		expect(disconnectedEvents.length).toBe(1);
	});

	test('disconnect prevents reconnection', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();
		client.disconnect();

		timers.advance(60_000);
		expect(sockets.length).toBe(1);
	});

	test('disconnect while connecting ignores later open and close events', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const disconnectedEvents: unknown[] = [];
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		client.disconnect();

		// The socket later reports open and then close — both must be ignored.
		sockets[0].open();
		sockets[0].close();

		timers.advance(60_000);
		expect(disconnectedEvents.length).toBe(0);
		expect(sockets.length).toBe(1);
	});

	test('disconnect ignores a later socket error', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const errors: unknown[] = [];
		const disconnectedEvents: unknown[] = [];
		client.on('error', () => errors.push(true));
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		client.disconnect();

		sockets[0].emit('error', new Error('after disconnect'));

		timers.advance(60_000);
		expect(errors.length).toBe(1); // error event is still forwarded
		expect(disconnectedEvents.length).toBe(0);
		expect(sockets.length).toBe(1);
	});

	test('terminates and reconnects when no pong arrives within two ping intervals', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const disconnectedEvents: unknown[] = [];
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();

		timers.advance(30_000);
		expect(sockets[0].sent).toEqual(['{"type":"ping"}']);
		expect(sockets[0].terminated).toBe(false);

		timers.advance(30_000);
		expect(sockets[0].terminated).toBe(true);
		expect(disconnectedEvents).toHaveLength(1);

		timers.advance(1000);
		expect(sockets).toHaveLength(2);
	});

	test('timely pongs do not trigger a false disconnect', async () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const disconnectedEvents: unknown[] = [];
		client.on('disconnected', () => disconnectedEvents.push(true));

		client.connect();
		expect(sockets).toHaveLength(1);
		sockets[0].open();

		for (let tick = 0; tick < 4; tick++) {
			timers.advance(30_000);
			sockets[0].receive({ type: 'pong' });
		}

		expect(sockets[0].terminated).toBe(false);
		expect(disconnectedEvents).toHaveLength(0);
		expect(sockets).toHaveLength(1);
	});

	test('normalizes trailing /ws and trailing slashes on relayUrl', () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com/ws/', 'abc123', 'member-1', {
			createWebSocket: factory,
		});
		client.connect();

		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe('wss://relay.example.com/ws?group=abc123&member=member-1');
	});

	test('rejects inbound frames exceeding 64 KiB before JSON.parse', () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const frames: ServerMessage[] = [];
		const errors: Error[] = [];
		client.on('frame', (frame: ServerMessage) => frames.push(frame));
		client.on('error', (err: Error) => errors.push(err));

		client.connect();
		sockets[0].open();
		const oversized = JSON.stringify({ type: 'error', code: 'big', message: 'x'.repeat(64 * 1024 + 1) });
		sockets[0].emit('message', oversized);

		expect(frames).toHaveLength(0);
		expect(errors).toHaveLength(1);
		expect(errors[0].message).toContain('65536 byte limit');
	});

	test('default WebSocket creation passes maxPayload equal to MAX_INBOUND_FRAME_BYTES', () => {
		const captured: Array<{ url: string; options: WebSocket.ClientOptions }> = [];
		class SpyWebSocket extends MockSocket {
			constructor(url: string, options: WebSocket.ClientOptions) {
				super(url);
				captured.push({ url, options });
				sockets.push(this);
			}
		}

		client = new RelayClient('wss://relay.example.com', 'abc123', 'member-1', {
			webSocketCtor: SpyWebSocket as unknown as new (
				url: string,
				options: WebSocket.ClientOptions,
			) => WebSocket,
		});
		client.connect();

		expect(MAX_INBOUND_FRAME_BYTES).toBe(64 * 1024);
		expect(captured).toHaveLength(1);
		expect(captured[0].url).toBe('wss://relay.example.com/ws?group=abc123&member=member-1');
		expect(captured[0].options).toEqual({ maxPayload: MAX_INBOUND_FRAME_BYTES });
	});

	test('sanitizeForLog strips control characters and bounds length', async () => {
		const { sanitizeForLog } = await import('../logger');
		expect(sanitizeForLog('bad\r\ncode\x00\x1f\x7fhere')).toBe('bad  code   here');
		expect(sanitizeForLog('a'.repeat(250), 10)).toBe('aaaaaaaaaa…');
	});

	test('does not embed raw untrusted frame text when JSON.parse throws a non-Error', () => {
		const factory = createFactory();
		client = new RelayClient('wss://relay.example.com', 'group', 'member', {
			createWebSocket: factory,
		});

		const errors: Error[] = [];
		client.on('error', (err: Error) => errors.push(err));
		client.connect();
		sockets[0].open();

		const originalParse = JSON.parse;
		JSON.parse = () => {
			throw 'non-error-throw';
		};
		try {
			sockets[0].emit('message', 'SECRET_UNTRUSTED_FRAME_TEXT');
		} finally {
			JSON.parse = originalParse;
		}

		expect(errors).toHaveLength(1);
		expect(errors[0].message).toBe('Invalid frame');
		expect(errors[0].message).not.toContain('SECRET_UNTRUSTED_FRAME_TEXT');
	});
});
