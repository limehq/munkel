import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { ClientMessage, ServerMessage } from '../core';
import { sanitizeForLog } from './logger';

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = PING_INTERVAL_MS * 2;
export const MAX_INBOUND_FRAME_BYTES = 64 * 1024;

export type WebSocketConstructor = new (url: string, options: WebSocket.ClientOptions) => WebSocket;

export function createRelayWebSocket(
	url: string,
	WebSocketCtor: WebSocketConstructor = WebSocket,
): WebSocket {
	return new WebSocketCtor(url, { maxPayload: MAX_INBOUND_FRAME_BYTES });
}

export class RelayClient extends EventEmitter {
	private readonly url: string;
	private readonly logUrl: string;
	private readonly groupId: string;
	private readonly createWebSocket: (url: string) => WebSocket;
	private socket: WebSocket | null = null;
	private running = false;
	private backoffMs = 1000;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private pingTimer: ReturnType<typeof setInterval> | null = null;
	private lastPongAt = 0;

	constructor(
		relayUrl: string,
		groupId: string,
		memberId: string,
		options?: { createWebSocket?: (url: string) => WebSocket; webSocketCtor?: WebSocketConstructor },
	) {
		super();
		const base = relayUrl.replace(/\/+$/, '').replace(/\/ws$/, '');
		this.groupId = groupId;
		this.url = `${base}/ws?group=${groupId}&member=${memberId}`;
		this.logUrl = `${base}/ws?group=${groupId}&member=${memberId.slice(0, 8)}…`;
		this.createWebSocket = options?.createWebSocket ?? ((url) => createRelayWebSocket(url, options?.webSocketCtor));
	}

	private log(event: string, data: Record<string, unknown> = {}): void {
		try {
			console.error(`[relay] ${event}`, JSON.stringify({ url: this.logUrl, ...data }));
		} catch {
		}
	}

	connect(): void {
		if (this.running) return;
		this.running = true;
		this.backoffMs = 1000;
		this.connectNow();
	}

	disconnect(): void {
		this.running = false;
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		this.stopPing();
		if (this.socket) {
			try {
				this.socket.close();
			} catch {
			}
			this.socket = null;
		}
	}

	send(message: ClientMessage): boolean {
		if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
			return false;
		}
		try {
			this.socket.send(JSON.stringify(message));
			return true;
		} catch {
			return false;
		}
	}

	private connectNow(): void {
		if (!this.running) return;
		this.log('connecting');

		try {
			const socket = this.createWebSocket(this.url);
			this.socket = socket;

			socket.on('open', () => {
				if (!this.running || this.socket !== socket) return;
				this.log('open');
				this.backoffMs = 1000;
				this.startPing();
			});

			socket.on('message', (data) => {
				if (this.socket !== socket) return;
				this.handleMessage(data);
			});

			socket.on('error', (err: Error) => {
				this.log('socket-error', { message: err.message });
				this.emit('error', err);
				this.handleConnectionLost(socket);
			});

			socket.on('close', (code?: number, reason?: Buffer) => {
				const closeInfo = { code, reason: reason !== undefined ? sanitizeForLog(reason.toString()) : undefined };
				this.log('close', { groupId: this.groupId, ...closeInfo });
				this.handleConnectionLost(socket, closeInfo);
			});
		} catch (err) {
			this.log('connect-threw', {
				message: err instanceof Error ? err.message : String(err),
			});
			this.emit('error', err instanceof Error ? err : new Error(String(err)));
			this.scheduleReconnect();
		}
	}

	private handleConnectionLost(
		socket: WebSocket,
		closeInfo: { code?: number; reason?: string } = {},
	): void {
		if (!this.running || this.socket !== socket) return;
		this.socket = null;
		this.stopPing();
		try {
			socket.terminate();
		} catch {
		}
		if (this.running) {
			this.emit('disconnected');
			this.log('reconnect', {
				groupId: this.groupId,
				code: closeInfo.code,
				reason: closeInfo.reason,
				backoffMs: this.backoffMs,
			});
			this.scheduleReconnect();
		}
	}

	private scheduleReconnect(): void {
		if (!this.running || this.reconnectTimer) return;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connectNow();
		}, this.backoffMs);
		this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
	}

	private startPing(): void {
		this.stopPing();
		this.lastPongAt = Date.now();
		this.pingTimer = setInterval(() => {
			this.send({ type: 'ping' });
			this.checkPongTimeout();
		}, PING_INTERVAL_MS);
	}

	private checkPongTimeout(): void {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) return;
		if (Date.now() - this.lastPongAt < PONG_TIMEOUT_MS) return;
		this.log('pong-timeout', {
			elapsedMs: Date.now() - this.lastPongAt,
			timeoutMs: PONG_TIMEOUT_MS,
		});
		this.handleConnectionLost(socket);
	}

	private stopPing(): void {
		if (this.pingTimer) {
			clearInterval(this.pingTimer);
			this.pingTimer = null;
		}
	}

	private handleMessage(data: WebSocket.Data): void {
		let byteLength: number;
		if (typeof data === 'string') {
			byteLength = Buffer.byteLength(data, 'utf8');
		} else if (Buffer.isBuffer(data)) {
			byteLength = data.byteLength;
		} else if (Array.isArray(data)) {
			byteLength = data.reduce((sum, chunk) => sum + chunk.byteLength, 0);
		} else {
			byteLength = data.byteLength;
		}
		if (byteLength > MAX_INBOUND_FRAME_BYTES) {
			this.log('frame-too-large', { byteLength });
			this.emit('error', new Error(`Inbound frame exceeds ${MAX_INBOUND_FRAME_BYTES} byte limit`));
			return;
		}
		let text: string;
		if (typeof data === 'string') {
			text = data;
		} else if (Buffer.isBuffer(data)) {
			text = data.toString('utf8');
		} else if (Array.isArray(data)) {
			text = Buffer.concat(data).toString('utf8');
		} else {
			text = Buffer.from(data).toString('utf8');
		}
		try {
			const frame = JSON.parse(text) as ServerMessage;
			if (frame.type === 'pong') {
				this.lastPongAt = Date.now();
			}
			this.emit('frame', frame);
		} catch (err) {
			this.emit('error', err instanceof Error ? err : new Error('Invalid frame'));
		}
	}
}
