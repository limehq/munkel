import net from 'node:net';
import type { ControlRequest, ControlResponse } from './control.js';

export class TransportError extends Error {
  readonly connectFailed: boolean;

  constructor(message: string, cause?: unknown, connectFailed = false) {
    super(message);
    this.name = 'TransportError';
    this.cause = cause;
    this.connectFailed = connectFailed;
  }
}

function sanitizePath(path: string): string {
  return path.trim();
}

export const MAX_CONTROL_LINE_BYTES = 64 * 1024;

export interface ControlServer {
  close(): Promise<void>;
}

export interface ControlServerOptions {
  idleTimeoutMs?: number;
}

export function createControlServer(
  pipeName: string,
  handler: (request: ControlRequest) => Promise<ControlResponse>,
  options?: ControlServerOptions,
): Promise<ControlServer> {
  const idleTimeoutMs = options?.idleTimeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      let buffer = '';
      let handled = false;
      socket.setEncoding('utf8');
      socket.setTimeout(idleTimeoutMs, () => {
        if (!handled) {
          socket.destroy();
        }
      });

      const rejectOversized = () => {
        handled = true;
        socket.setTimeout(0);
        buffer = '';
        socket.pause();
        const errResp: ControlResponse = {
          ok: false,
          error: `Control request exceeds ${MAX_CONTROL_LINE_BYTES} byte limit`,
        };
        if (socket.writable && !socket.destroyed) {
          socket.write(`${JSON.stringify(errResp)}\n`, () => {
            socket.destroy();
          });
        } else {
          socket.destroy();
        }
      };

      socket.on('data', async (chunk: string) => {
        if (handled) return;
        buffer += chunk;
        const newlineIndex = buffer.indexOf('\n');
        if (newlineIndex === -1) {
          if (Buffer.byteLength(buffer, 'utf8') > MAX_CONTROL_LINE_BYTES) {
            rejectOversized();
          }
          return;
        }

        const rawLine = buffer.slice(0, newlineIndex);
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_CONTROL_LINE_BYTES) {
          rejectOversized();
          return;
        }

        handled = true;
        socket.setTimeout(0);
        buffer = '';
        const line = rawLine.trim();

        let response: ControlResponse;
        try {
          const request = JSON.parse(line) as ControlRequest;
          response = await handler(request);
        } catch (err) {
          response = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        if (!socket.destroyed) {
          socket.write(`${JSON.stringify(response)}\n`, () => {
            socket.end();
          });
        }
      });

      socket.on('error', () => {
        socket.destroy();
      });
    });

    server.on('error', (err) => {
      reject(new TransportError(`Failed to start control server on ${pipeName}`, err));
    });

    server.listen(sanitizePath(pipeName), () => {
      resolve({
        close() {
          return new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
          });
        },
      });
    });
  });
}

export interface ControlClient {
  request(req: ControlRequest): Promise<ControlResponse>;
  close(): Promise<void>;
}

export function createControlClient(pipeName: string): Promise<ControlClient> {
  const path = sanitizePath(pipeName);
  const activeSockets = new Set<net.Socket>();
  let closed = false;

  function request(req: ControlRequest): Promise<ControlResponse> {
    if (closed) {
      return Promise.reject(new TransportError('Control client is closed'));
    }
    return new Promise((resolveRequest, rejectRequest) => {
      let settled = false;
      let connected = false;
      let buffer = '';

      const socket = net.createConnection(path, () => {
        if (closed) {
          socket.destroy();
          return;
        }
        connected = true;
        socket.setEncoding('utf8');
        socket.write(`${JSON.stringify(req)}\n`);
      });
      activeSockets.add(socket);

      const fail = (err: TransportError) => {
        if (settled) return;
        settled = true;
        activeSockets.delete(socket);
        socket.destroy();
        rejectRequest(err);
      };

      socket.on('data', (chunk: string) => {
        if (settled) return;
        buffer += chunk;
        const newlineIndex = buffer.indexOf('\n');
        if (newlineIndex === -1) {
          if (Buffer.byteLength(buffer, 'utf8') > MAX_CONTROL_LINE_BYTES) {
            fail(new TransportError(`Control response exceeds ${MAX_CONTROL_LINE_BYTES} byte limit`));
          }
          return;
        }

        const rawLine = buffer.slice(0, newlineIndex);
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_CONTROL_LINE_BYTES) {
          fail(new TransportError(`Control response exceeds ${MAX_CONTROL_LINE_BYTES} byte limit`));
          return;
        }

        settled = true;
        activeSockets.delete(socket);
        const line = rawLine.trim();
        socket.end();
        try {
          resolveRequest(JSON.parse(line) as ControlResponse);
        } catch (err) {
          rejectRequest(new TransportError('Server returned invalid JSON', err));
        }
      });

      socket.on('error', (err) => {
        fail(new TransportError(`Control request failed on ${pipeName}`, err, !connected));
      });

      socket.on('close', () => {
        activeSockets.delete(socket);
        if (settled) return;
        settled = true;
        rejectRequest(new TransportError('Connection closed before response', undefined, !connected));
      });
    });
  }

  return Promise.resolve({
    request,
    close() {
      closed = true;
      for (const socket of activeSockets) {
        socket.destroy();
      }
      activeSockets.clear();
      return Promise.resolve();
    },
  });
}

export function probeControlPipe(pipeName: string, timeoutMs = 500): Promise<boolean> {
  const path = sanitizePath(pipeName);
  if (!path) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection(path);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}
