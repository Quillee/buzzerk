import { createServer, type Socket } from 'node:net';
import { PeerServer } from 'peer';

export const BROKER_PATH = '/buzzerk';

type Closable = { readonly close: (callback: () => void) => unknown };

export type Broker = { readonly port: number; readonly stop: () => Promise<void> };

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const address = probe.address();
      probe.close(() => {
        if (typeof address === 'object' && address !== null) resolve(address.port);
        else reject(new Error('no port assigned'));
      });
    });
  });
}

export function startBroker(port: number): Promise<Broker> {
  return new Promise((resolve) => {
    PeerServer({ port, path: BROKER_PATH, allow_discovery: true }, (server) => {
      const sockets = new Set<Socket>();
      server.on('connection', (socket: Socket) => {
        sockets.add(socket);
        socket.on('close', () => {
          sockets.delete(socket);
        });
      });
      resolve({ port, stop: () => stopBroker(server, sockets) });
    });
  });
}

export function startSilentListener(port: number): Promise<() => Promise<void>> {
  return new Promise((resolve) => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => {
        sockets.delete(socket);
      });
    });
    server.listen(port, () => {
      resolve(() => stopBroker(server, sockets));
    });
  });
}

function stopBroker(server: Closable, sockets: ReadonlySet<Socket>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    for (const socket of sockets) socket.destroy();
  });
}

export async function brokerLists(port: number, peerId: string): Promise<boolean> {
  const response = await fetch(`http://localhost:${port}${BROKER_PATH}/peerjs/peers`);
  if (!response.ok) return false;
  const ids: unknown = await response.json();
  return Array.isArray(ids) && ids.includes(peerId);
}
