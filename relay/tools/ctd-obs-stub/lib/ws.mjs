// A minimal RFC 6455 WebSocket server side, enough for obs-websocket 5 over JSON: text frames
// (fragmented or not), ping/pong, close with a code and reason. No extensions (no compression),
// no binary messages (obs-websocket's msgpack subprotocol is not offered). No npm packages.

import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 16 * 1024 * 1024;

/**
 * Finish the upgrade on an HTTP 'upgrade' event and return a connection, or null after refusing.
 * opts.protocols: subprotocols this server speaks, in preference order; when the client offers
 * some and none match, the upgrade is refused with 400 (like obs-websocket).
 */
export function acceptUpgrade(req, socket, head, opts = {}) {
  const key = req.headers['sec-websocket-key'];
  const version = req.headers['sec-websocket-version'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (req.method !== 'GET' || upgrade !== 'websocket' || !key || version !== '13') {
    refuse(socket, 400, 'Bad WebSocket upgrade');
    return null;
  }
  const offered = String(req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let protocol = null;
  if (offered.length) {
    protocol = (opts.protocols || []).find((p) => offered.includes(p)) || null;
    if (!protocol) {
      refuse(socket, 400, 'Unsupported WebSocket subprotocol');
      return null;
    }
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
  ];
  if (protocol) lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  socket.write(lines.join('\r\n') + '\r\n\r\n');
  socket.setNoDelay(true);
  const conn = new WsConnection(socket, protocol);
  if (head && head.length) conn._onData(head);
  return conn;
}

function refuse(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export class WsConnection {
  constructor(socket, protocol) {
    this.socket = socket;
    this.protocol = protocol;
    this.open = true;
    this._buf = Buffer.alloc(0);
    this._frag = null; // { opcode, parts: Buffer[] }
    this._handlers = { message: [], close: [] };
    this._closeSent = false;
    socket.on('data', (d) => this._onData(d));
    // The HTTP server's sockets stay half open: a peer that goes away with a plain FIN (no close
    // frame) would otherwise leave this connection, and its session, behind for good.
    socket.on('end', () => socket.destroy());
    socket.on('close', () => this._finish(1006, ''));
    socket.on('error', () => this._finish(1006, ''));
  }

  on(event, fn) {
    this._handlers[event].push(fn);
    return this;
  }

  send(text) {
    if (!this.open || this._closeSent) return;
    this._writeFrame(0x1, Buffer.from(text, 'utf8'));
  }

  /** Send a close frame (code, reason) and end the socket shortly after. */
  close(code = 1000, reason = '') {
    if (!this.open || this._closeSent) return;
    this._closeSent = true;
    const r = Buffer.from(String(reason).slice(0, 120), 'utf8');
    const payload = Buffer.alloc(2 + r.length);
    payload.writeUInt16BE(code, 0);
    r.copy(payload, 2);
    this._writeFrame(0x8, payload);
    // Wait for the client's close, but not forever.
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this._closeCode = code;
    this._closeReason = String(reason);
  }

  /** Drop the TCP connection without a close frame (a crash, as the client sees it). */
  terminate() {
    this.socket.destroy();
  }

  _writeFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      /* socket gone */
    }
  }

  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    for (;;) {
      const f = this._parse();
      if (!f) return;
      this._onFrame(f);
      if (!this.open) return;
    }
  }

  _parse() {
    const b = this._buf;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE)) {
        this._protocolError(1009, 'Message too big');
        return null;
      }
      len = Number(big);
      off = 10;
    }
    if (!masked) {
      this._protocolError(1002, 'Client frames must be masked');
      return null;
    }
    if (b.length < off + 4 + len) return null;
    const mask = b.subarray(off, off + 4);
    const payload = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    this._buf = b.subarray(off + 4 + len);
    return { fin, opcode, payload };
  }

  _protocolError(code, reason) {
    this._buf = Buffer.alloc(0);
    this.close(code, reason);
    this.socket.destroy();
  }

  _onFrame({ fin, opcode, payload }) {
    switch (opcode) {
      case 0x0: // continuation
        if (!this._frag) return this._protocolError(1002, 'Unexpected continuation');
        this._frag.parts.push(payload);
        if (fin) {
          const whole = Buffer.concat(this._frag.parts);
          const op = this._frag.opcode;
          this._frag = null;
          this._deliver(op, whole);
        }
        return;
      case 0x1:
      case 0x2:
        if (this._frag) return this._protocolError(1002, 'Interleaved message');
        if (!fin) {
          this._frag = { opcode, parts: [payload] };
          return;
        }
        return this._deliver(opcode, payload);
      case 0x8: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        if (!this._closeSent) {
          this._closeSent = true;
          this._writeFrame(0x8, payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0));
        }
        this.socket.end();
        this._finish(code, reason);
        return;
      }
      case 0x9:
        this._writeFrame(0xa, payload);
        return;
      case 0xa:
        return;
      default:
        return this._protocolError(1002, 'Unknown opcode');
    }
  }

  _deliver(opcode, payload) {
    if (opcode === 0x2) {
      // obs-websocket closes with MessageDecodeError on binary in JSON mode.
      for (const fn of this._handlers.message) fn(null, payload);
      return;
    }
    const text = payload.toString('utf8');
    for (const fn of this._handlers.message) fn(text, null);
  }

  _finish(code, reason) {
    if (!this.open) return;
    this.open = false;
    const c = this._closeCode ?? code;
    const r = this._closeReason ?? reason;
    for (const fn of this._handlers.close) fn(c, r);
  }
}
