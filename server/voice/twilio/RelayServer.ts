import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { config, isTwilioConfigured } from '../../config';
import { CallSession } from '../agent/CallSession';
import { getSessionDeps } from '../agent/deps';
import { vlog } from '../log';
import { verifyRelayToken } from './signature';

export const RELAY_PATH = '/twilio/relay';

function reject(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * Accepts Conversation Relay WebSocket connections at /twilio/relay. The upgrade has no other authentication, so it
 * requires the short-lived signed token that the validated voice webhook put in the URL. Anything else is refused.
 */
export function attachRelayServer(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== RELAY_PATH) return reject(socket, '404 Not Found');
    if (!isTwilioConfigured()) return reject(socket, '503 Service Unavailable');
    const claims = verifyRelayToken(url.searchParams.get('token'), config.twilio.authToken);
    if (!claims) { vlog('relay.rejected'); return reject(socket, '401 Unauthorized'); }
    wss.handleUpgrade(req, socket, head, (ws) => new CallSession(ws, claims, getSessionDeps()).start());
  });
  return wss;
}
