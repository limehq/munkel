import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	getControlPipePath,
	readControlPipeName,
	writeControlPipeName,
	type ControlRequest,
	type ControlResponse,
} from '../control.js';
import {
	createControlClient,
	TransportError,
	createControlServer,
	MAX_CONTROL_LINE_BYTES,
	probeControlPipe,
	TransportError,
	type ControlClient,
	type ControlServer,
} from '../transport.js';

function makePipeName(tempDir: string, tag: string): string {
	if (process.platform === 'win32') {
		return `\\\\.\\pipe\\munkel-wire-test-${process.pid}-${tag}-${Math.random().toString(36).slice(2)}`;
	}
	return join(tempDir, `${tag}.sock`);
}

describe('control transport', () => {
	const servers: ControlServer[] = [];
	const netServers: net.Server[] = [];
	const clients: ControlClient[] = [];
	const sockets: net.Socket[] = [];
	const tempDirs: string[] = [];
	const origLocalAppData = process.env.LOCALAPPDATA;
	const origXdgConfigHome = process.env.XDG_CONFIG_HOME;

	afterEach(async () => {
		for (const socket of sockets.splice(0)) {
			socket.destroy();
		}
		for (const client of clients.splice(0)) {
			await client.close();
		}
		for (const server of servers.splice(0)) {
			await server.close();
		}
		for (const server of netServers.splice(0)) {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
		if (origLocalAppData === undefined) {
			delete process.env.LOCALAPPDATA;
		} else {
			process.env.LOCALAPPDATA = origLocalAppData;
		}
		if (origXdgConfigHome === undefined) {
			delete process.env.XDG_CONFIG_HOME;
		} else {
			process.env.XDG_CONFIG_HOME = origXdgConfigHome;
		}
	});

	async function makeTempDir(): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), 'munkel-wire-transport-'));
		tempDirs.push(dir);
		return dir;
	}

	it('exposes MAX_CONTROL_LINE_BYTES as 64 KiB', () => {
		expect(MAX_CONTROL_LINE_BYTES).toBe(64 * 1024);
	});

	it('rejects oversized client requests on the server with and without newline', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'srv-cap');
		let handlerCalled = false;
		const server = await createControlServer(pipe, async () => {
			handlerCalled = true;
			return { ok: true };
		});
		servers.push(server);

		const client = await createControlClient(pipe);
		clients.push(client);
		const hugeReq: ControlRequest = {
			action: 'send',
			text: 'x'.repeat(MAX_CONTROL_LINE_BYTES),
		};
		const resp = await client.request(hugeReq);
		expect(resp.ok).toBe(false);
		expect(resp.error).toContain(`${MAX_CONTROL_LINE_BYTES} byte limit`);
		expect(handlerCalled).toBe(false);

		const rawResp = await new Promise<ControlResponse>((resolve, reject) => {
			const socket = net.createConnection(pipe, () => {
				socket.write('x'.repeat(MAX_CONTROL_LINE_BYTES + 1));
			});
			sockets.push(socket);
			socket.setEncoding('utf8');
			let data = '';
			socket.on('data', (chunk) => {
				data += chunk;
			});
			socket.on('close', () => {
				try {
					resolve(JSON.parse(data.trim()) as ControlResponse);
				} catch (err) {
					reject(err);
				}
			});
			socket.on('error', reject);
		});
		expect(rawResp.ok).toBe(false);
		expect(rawResp.error).toContain(`${MAX_CONTROL_LINE_BYTES} byte limit`);
		expect(handlerCalled).toBe(false);
	});

	it('rejects oversized server responses on the client', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'cli-cap');
		const rawServer = net.createServer((socket) => {
			socket.once('data', () => {
				const huge = JSON.stringify({ ok: true, error: 'y'.repeat(MAX_CONTROL_LINE_BYTES + 1) });
				socket.write(`${huge}\n`);
			});
		});
		netServers.push(rawServer);
		await new Promise<void>((resolve) => rawServer.listen(pipe, resolve));

		const client = await createControlClient(pipe);
		clients.push(client);
		await expect(client.request({ action: 'groups' })).rejects.toThrow(
			`Control response exceeds ${MAX_CONTROL_LINE_BYTES} byte limit`,
		);
	});

	it('enforces a single request per connection on the server', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'single-req');
		const seen: ControlRequest[] = [];
		const server = await createControlServer(pipe, async (req) => {
			seen.push(req);
			return { ok: true };
		});
		servers.push(server);

		const lines = await new Promise<string>((resolve, reject) => {
			const socket = net.createConnection(pipe, () => {
				socket.write(`${JSON.stringify({ action: 'groups' })}\n${JSON.stringify({ action: 'send', text: 'second' })}\n`);
			});
			sockets.push(socket);
			socket.setEncoding('utf8');
			let buf = '';
			socket.on('data', (chunk) => {
				buf += chunk;
			});
			socket.on('close', () => resolve(buf));
			socket.on('error', reject);
		});

		expect(seen).toEqual([{ action: 'groups' }]);
		expect(lines.trim().split('\n')).toHaveLength(1);
		expect(JSON.parse(lines.trim())).toEqual({ ok: true });
	});

	it('ControlClient.close() destroys in-flight sockets and rejects new requests', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'client-close');
		let resolveAccepted!: () => void;
		const accepted = new Promise<void>((resolve) => {
			resolveAccepted = resolve;
		});
		const server = await createControlServer(pipe, () => {
			resolveAccepted();
			return new Promise<ControlResponse>(() => {});
		});
		servers.push(server);

		const client = await createControlClient(pipe);
		clients.push(client);

		const pending = client.request({ action: 'groups' });
		const pendingError = pending.then(
			() => null,
			(err: unknown) => err,
		);
		await accepted;

		await client.close();
		expect(await pendingError).toBeInstanceOf(TransportError);
		await expect(client.request({ action: 'groups' })).rejects.toThrow('Control client is closed');
	});

	it('probeControlPipe returns true when listening and false when absent', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'probe');
		expect(await probeControlPipe('')).toBe(false);
		expect(await probeControlPipe(pipe, 150)).toBe(false);

		const server = await createControlServer(pipe, async () => ({ ok: true }));
		servers.push(server);

		expect(await probeControlPipe(pipe, 500)).toBe(true);
	});

	it('readControlPipeName returns null when control.pipe is missing or empty and reads written name', async () => {
		const dir = await makeTempDir();
		process.env.LOCALAPPDATA = dir;
		process.env.XDG_CONFIG_HOME = dir;

		expect(existsSync(getControlPipePath())).toBe(false);
		expect(readControlPipeName()).toBeNull();

		writeControlPipeName('  \\\\.\\pipe\\Munkel-test-123  ');
		expect(readControlPipeName()).toBe('\\\\.\\pipe\\Munkel-test-123');

		await writeFile(getControlPipePath(), '   \n', 'utf8');
		expect(readControlPipeName()).toBeNull();
	});

	it('destroys idle client connections that send no line within idleTimeoutMs', async () => {
		const dir = await makeTempDir();
		const pipe = makePipeName(dir, 'idle-timeout');
		let handlerCalled = false;
		const server = await createControlServer(
			pipe,
			async () => {
				handlerCalled = true;
				return { ok: true };
			},
			{ idleTimeoutMs: 50 },
		);
		servers.push(server);

		const closed = await new Promise<boolean>((resolve, reject) => {
			const socket = net.createConnection(pipe, () => {
				socket.write('partial-without-newline');
			});
			sockets.push(socket);
			socket.on('close', () => resolve(true));
			socket.on('error', reject);
		});

		expect(closed).toBe(true);
		expect(handlerCalled).toBe(false);
	});

	it('marks TransportError.connectFailed true before connect and false when closed after connect (S2)', async () => {
		const dir = await makeTempDir();
		const missingPipe = makePipeName(dir, 'missing');
		const missingClient = await createControlClient(missingPipe);
		let missingErr: unknown;
		try {
			await missingClient.request({ action: 'groups' });
		} catch (err) {
			missingErr = err;
		}
		expect(missingErr).toBeInstanceOf(TransportError);
		expect((missingErr as TransportError).connectFailed).toBe(true);

		const dropPipe = makePipeName(dir, 'drop');
		const dropServer = net.createServer((socket) => {
			socket.once('data', () => {
				socket.destroy();
			});
		});
		await new Promise<void>((resolve) => dropServer.listen(dropPipe, resolve));
		servers.push({
			close: () => new Promise<void>((resolve) => dropServer.close(() => resolve())),
		});

		const dropClient = await createControlClient(dropPipe);
		let dropErr: unknown;
		try {
			await dropClient.request({ action: 'groups' });
		} catch (err) {
			dropErr = err;
		}
		expect(dropErr).toBeInstanceOf(TransportError);
		expect((dropErr as TransportError).connectFailed).toBe(false);
	});
});
