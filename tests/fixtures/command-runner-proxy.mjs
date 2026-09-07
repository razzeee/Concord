import { createServer, request } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Acceptance-only transport coordination. No adapter, signature, request body or
// runner response is replaced. Preparation credentials are streamed, not logged.
export function createRunnerTransport({ target, token }) {
  const destination = new URL(target);
  if (destination.protocol !== 'http:' || !token) throw Error('private test transport required');
  let armed = null, held = null;
  const cancellations = [];
  const server = createServer(async (req, res) => {
    const fail = (status) => { res.writeHead(status); res.end(); };
    const json = (value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.url === '/_health') return json({ ready: true });
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) return fail(400);
    if (req.url?.startsWith('/_control/')) {
      const supplied = String(req.headers['x-acceptance-token'] ?? '');
      if (Buffer.byteLength(supplied) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) return fail(403);
      if (req.method === 'GET' && req.url === '/_control/state') return json({ held: held?.identity ?? null, cancellations });
      if (req.method === 'POST' && req.url === '/_control/release') {
        const pending = held; held = null; armed = null;
        if (pending) { clearTimeout(pending.timer); pending.forward(); }
        return json({ released: true });
      }
      if (req.method === 'POST' && req.url === '/_control/arm') {
        if (held) return fail(409);
        try {
          let raw = ''; for await (const bytes of req) { raw += bytes; if (raw.length > 1024) return fail(413); }
          const body = JSON.parse(raw);
          if (Object.keys(body).length !== 1 || !/^[0-9a-f-]{36}$/.test(body.commandId)) return fail(400);
          armed = body.commandId; cancellations.length = 0; return json({ armed: true });
        } catch { return fail(400); }
      }
      return fail(404);
    }
    const forward = (body) => {
      const cancel = /^\/commands\/executions\/([0-9a-f-]{36})\/cancel$/.exec(req.url ?? '');
      const upstream = request(new URL(req.url, destination), { method: req.method, headers: { ...req.headers, host: destination.host } }, (response) => {
        if (cancel && cancellations.length < 128) cancellations.push({ operationId: cancel[1], signed: typeof req.headers['x-concord-signature'] === 'string' && typeof req.headers['x-concord-body-sha256'] === 'string', status: response.statusCode });
        res.writeHead(response.statusCode, response.headers); response.pipe(res);
        response.on('error', () => res.destroy());
      });
      upstream.on('error', () => { if (!res.headersSent) fail(502); else res.destroy(); });
      res.on('close', () => upstream.destroy());
      if (body) upstream.end(body); else req.pipe(upstream);
    };
    if (req.method === 'POST' && req.url === '/commands/executions' && armed) {
      try {
        const chunks = []; let size = 0;
        for await (const bytes of req) { size += bytes.length; if (size > 1048576) return fail(413); chunks.push(bytes); }
        const raw = Buffer.concat(chunks), body = JSON.parse(raw.toString());
        if (body.command?.commandRequestId !== armed) return forward(raw);
        if (held) return fail(503);
        const identity = { commandId: armed, operationId: body.executionOperationId };
        const timer = setTimeout(() => { if (held?.identity === identity) held = null; fail(503); }, 45000);
        held = { identity, timer, forward: () => forward(raw) };
        server.emit('held', identity);
      } catch { fail(400); }
    } else forward();
  });
  server.on('close', () => { if (held) clearTimeout(held.timer); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  createRunnerTransport({ target: process.env.TARGET_RUNNER_URL, token: process.env.ACCEPTANCE_PROXY_TOKEN }).listen(4103, '0.0.0.0');
}
