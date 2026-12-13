// Inbound WebSocket adapter: authenticates the upgrade, validates every message, maps it to a use case,
// and always answers (STATE or ERROR) so the browser never hangs on "processing".

import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { CallNotFoundError, EmptyInputError, type CallService, type CallerInput, type Outcome } from '../application/callService';
import type { CallEventRecord, Logger } from '../application/ports';
import { BusyError } from './resilience';
import type { Call } from '../domain/callStateMachine';
import type { Config } from '../config';
import { AUDIO_MIME_TYPES, MAX_AUDIO_BYTES, MAX_TEXT_CHARS, type ServerMessage } from '../../shared/protocol';
import { isAllowedOrigin, rateLimiter } from './http';
import { verifyCallToken } from './token';

function reject(socket: Duplex, status: string) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); // end() flushes the status line before closing
}

/** Turns an untrusted message into a use-case input, or a reason why not. */
export function parseClientMessage(raw: string, demoMode: boolean): { kind: 'utterance' | 'reply'; input: CallerInput } | { error: string } {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return { error: 'invalid JSON' };
  }
  if (m?.type !== 'utterance' && m?.type !== 'reply') return { error: 'unknown message type' };
  const kind = m.type;

  if (typeof m.audio === 'string') {
    const mimeType = typeof m.mimeType === 'string' ? m.mimeType.split(';')[0].trim() : '';
    if (!AUDIO_MIME_TYPES.includes(mimeType)) return { error: 'unsupported audio type' };
    const data = Buffer.from(m.audio, 'base64');
    if (!data.length || data.length > MAX_AUDIO_BYTES) return { error: 'audio empty or too large' };
    return { kind, input: { audio: { data, mimeType } } };
  }
  if (typeof m.text === 'string') {
    if (!demoMode) return { error: 'text input is only enabled in demo mode' };
    if (!m.text.trim() || m.text.length > MAX_TEXT_CHARS) return { error: 'text empty or too long' };
    return { kind, input: { text: m.text } };
  }
  return { error: 'message needs audio or text' };
}

type StateMessage = Extract<ServerMessage, { type: 'STATE' }>;

const stateMessage = (call: Call, events: CallEventRecord[], o?: Outcome): StateMessage => ({
  type: 'STATE',
  callId: call.id,
  state: call.state,
  events,
  action: o?.action,
  reason: o?.reason,
  transcript: call.transcript,
  analysis: call.analysis,
  speech: o?.speech,
});

export interface CallSockets {
  wss: WebSocketServer;
  /** Resolves when no message is being processed (or after `maxMs`): used for a graceful shutdown. */
  idle(maxMs: number): Promise<void>;
}

export function attachWebSocket(server: Server, cfg: Config, calls: CallService, log: Logger): CallSockets {
  // base64 inflates by 4/3, plus JSON overhead
  const wss = new WebSocketServer({ noServer: true, maxPayload: Math.ceil(MAX_AUDIO_BYTES * 1.4) });

  // Keyed by call, not by socket, so reconnecting does not reset the allowance.
  const allowMessage = rateLimiter(20, 10_000);
  // Every open tab on a call gets every STATE, so two consoles on one call never disagree.
  const byCall = new Map<string, Set<WebSocket>>();
  let inFlight = 0;
  const history = (callId: string) => calls.history(callId).catch(() => [] as CallEventRecord[]); // audit read failing must not hide a saved state

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node removes its own error listener on upgrade: without this, a client reset crashes the process.
    socket.on('error', () => socket.destroy());
    try {
      const url = new URL(req.url ?? '/', 'http://localhost'); // throws on targets like "//"
      if (url.pathname !== '/ws') return reject(socket, '404 Not Found');
      if (!isAllowedOrigin(req.headers.origin, req.headers.host, cfg.allowedOrigins)) return reject(socket, '403 Forbidden');
      const callId = verifyCallToken(url.searchParams.get('token') ?? '', cfg.sessionSecret);
      if (!callId) return reject(socket, '401 Unauthorized');
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, callId));
    } catch {
      reject(socket, '400 Bad Request');
    }
  });

  function onConnection(ws: WebSocket, callId: string) {
    const send = (m: ServerMessage) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    const tabs = byCall.get(callId) ?? new Set<WebSocket>();
    byCall.set(callId, tabs.add(ws));
    // speech plays only in the tab that asked, otherwise two consoles talk over each other
    const broadcast = (m: StateMessage) => {
      send(m);
      const quiet = JSON.stringify({ ...m, speech: undefined });
      tabs.forEach((t) => t !== ws && t.readyState === WebSocket.OPEN && t.send(quiet));
    };
    let alive = true;
    ws.on('pong', () => (alive = true));
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);

    // Reconnects resume from the database, so a dropped connection loses nothing.
    Promise.all([calls.get(callId), history(callId)]).then(
      ([c, ev]) => send(stateMessage(c, ev)),
      (e) => {
        if (e instanceof CallNotFoundError) return send({ type: 'ERROR', message: 'call not found: start a new call' });
        log.error('ws.load_failed', { callId, error: String(e) });
        send({ type: 'ERROR', message: 'could not load this call, reconnecting' });
        ws.close(1011, 'load failed'); // the browser reconnects with backoff
      },
    );

    ws.on('message', async (data) => {
      if (!allowMessage(callId)) return send({ type: 'ERROR', message: 'too many messages' });
      const parsed = parseClientMessage(data.toString(), cfg.demoMode);
      if ('error' in parsed) return send({ type: 'ERROR', message: parsed.error });
      inFlight++;
      try {
        const o = parsed.kind === 'utterance' ? await calls.handleUtterance(callId, parsed.input) : await calls.handleReply(callId, parsed.input);
        if (o.action === 'rejected') {
          // the browser is out of date (missed a reply, other tab acted): say so AND resync it
          send({ type: 'ERROR', message: `not allowed while call is ${o.call.state}` });
          return send(stateMessage(o.call, await history(callId)));
        }
        broadcast(stateMessage(o.call, await history(callId), o));
      } catch (e) {
        if (e instanceof EmptyInputError) return send({ type: 'ERROR', message: 'could not hear anything, please try again' });
        if (e instanceof BusyError) return send({ type: 'ERROR', message: 'speech service at capacity: handle this call manually' });
        if (e instanceof CallNotFoundError) return send({ type: 'ERROR', message: 'call not found' });
        log.error('ws.message_failed', { callId, error: String(e) });
        send({ type: 'ERROR', message: 'speech service unavailable: try again, or handle this call manually' });
      } finally {
        inFlight--;
      }
    });

    ws.on('error', (e) => log.warn('ws.socket_error', { callId, error: String(e) }));
    ws.on('close', () => {
      clearInterval(heartbeat);
      tabs.delete(ws);
      if (!tabs.size) byCall.delete(callId);
    });
  }

  return {
    wss,
    async idle(maxMs) {
      const until = Date.now() + maxMs;
      while (inFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    },
  };
}
