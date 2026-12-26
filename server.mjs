import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCatalog, readDataset } from './catalog.mjs';
import { createCommerce, Problem } from './commerce.mjs';
import { callTool, handleRpc, versions } from './mcp.mjs';
import { genie } from './genie.mjs';

const files = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8']
};
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
async function body(req) {
  let count = 0;
  const buffers = [];
  for await (const chunk of req) {
    count += chunk.length;
    if (count > 64 * 1024) throw new Problem('PAYLOAD_TOO_LARGE', 'This request is too large.', 413);
    buffers.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(buffers).toString('utf8')); }
  catch { throw new Problem('INVALID_JSON', 'Provide valid JSON.'); }
}
const route = (method, path) => method + ' ' + path;
const httpTools = new Map([
  ['POST /api/restaurants/search', 'search_restaurants'], ['POST /api/cart/items', 'add_to_cart'],
  ['GET /api/cart', 'view_cart'], ['POST /api/orders/preview', 'preview_order'], ['POST /api/orders', 'place_order']
]);
function stream(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no', connection: 'keep-alive' });
  res.flushHeaders();
  return (event, payload) => {
    if (!res.destroyed && !res.writableEnded) res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
  };
}
export function createApplication(options = {}) {
  const catalog = options.catalog ?? buildCatalog(readDataset(process.env.TWIGGY_DATA ?? 'data'));
  const commerce = createCommerce(catalog, {
    database: process.env.TWIGGY_DB ?? './var/twiggy.sqlite', ...options
  });
  const evalEnabled = options.evalEnabled ?? (process.env.ENABLE_EVAL !== 'false');
  const active = new Set();
  const limits = new Map();
  const allowed = new Set((process.env.ALLOWED_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean));
  const localInspector = /^https?:\/\/(?:localhost|127\.0\.0\.1):6274$/;
  function limit(key, maximum) {
    const stamp = Date.now();
    const period = Math.floor(stamp / 60_000);
    if (limits.size > 5000) for (const [name, entry] of limits) if (entry.period < period) limits.delete(name);
    const entry = limits.get(key);
    const count = entry?.period === period ? entry.count + 1 : 1;
    limits.set(key, { period, count });
    if (count > maximum) throw new Problem('RATE_LIMIT', 'Try again in a minute.', 429);
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method;
    const path = url.pathname;
    const signature = route(method, path);
    const origin = req.headers.origin;
    const socketAddress = req.socket.remoteAddress ?? 'unknown';
    const ip = process.env.TRUST_PROXY === 'true' ? String(req.headers['x-forwarded-for'] ?? socketAddress).split(',').at(-1).trim() : socketAddress;
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
    try {
      if ((path === '/mcp' || path.startsWith('/api/')) && origin) {
        const protocol = req.socket.encrypted || (process.env.TRUST_PROXY === 'true' && req.headers['x-forwarded-proto'] === 'https') ? 'https:' : 'http:';
        const own = origin === protocol + '//' + req.headers.host;
        const inspector = path === '/mcp' && localInspector.test(origin);
        if (!own && !inspector && !allowed.has(origin)) throw new Problem('INVALID_ORIGIN', 'Origin is not allowed.', 403);
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('vary', 'Origin');
        res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID');
        res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('access-control-expose-headers', 'MCP-Protocol-Version, WWW-Authenticate');
      }
      if (method === 'OPTIONS' && (path === '/mcp' || path.startsWith('/api/'))) { res.writeHead(204).end(); return; }
      if (method === 'GET' && Object.hasOwn(files, path)) {
        const [file, media] = files[path];
        const contents = await readFile(new URL(file, import.meta.url));
        res.writeHead(200, { 'content-type': media }); res.end(contents); return;
      }
      if (signature === 'GET /health') return json(res, 200, { ok: true, restaurants: catalog.restaurants.size, dishes: catalog.dishes.size });
      if (signature === 'GET /api/cities') return json(res, 200, { cities: catalog.cities });
      if (signature === 'POST /api/eval/token' && evalEnabled) {
        limit('eval:' + ip, 160);
        return json(res, 201, commerce.evalToken(await body(req)));
      }
      if (signature === 'POST /api/auth/signup' || signature === 'POST /api/auth/login') {
        limit('auth:' + ip, 15);
        const data = await body(req);
        return json(res, signature.endsWith('signup') ? 201 : 200, await (signature.endsWith('signup') ? commerce.signUp(data) : commerce.signIn(data)));
      }
      if (path !== '/mcp' && !path.startsWith('/api/')) throw new Problem('NOT_FOUND', 'Page not found.', 404);
      res.setHeader('cache-control', 'no-store');
      const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const user = commerce.authenticate(token);
      if (path === '/mcp') {
        if (method !== 'POST') { res.setHeader('allow', 'POST'); return json(res, 405, { error: 'Use POST for this stateless MCP endpoint.' }); }
        const accept = req.headers.accept ?? '';
        if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
          return json(res, 406, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Accept must include application/json and text/event-stream.' } });
        }
        const protocol = req.headers['mcp-protocol-version'];
        if (protocol && !versions.has(protocol)) return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Unsupported MCP protocol version.' } });
        let request;
        try { request = await body(req); }
        catch (error) {
          if (error.code !== 'INVALID_JSON') throw error;
          return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
        const result = handleRpc(commerce, user, request);
        if (!result) { res.writeHead(202).end(); return; }
        if (request?.method === 'initialize' && result.result) res.setHeader('mcp-protocol-version', result.result.protocolVersion);
        return json(res, 200, result);
      }
      if (signature === 'GET /api/profile') return json(res, 200, { email: user.email, profile: user.profile });
      if (signature === 'PATCH /api/profile') return json(res, 200, { profile: commerce.updateProfile(user, await body(req)) });
      if (signature === 'POST /api/auth/logout') { commerce.revoke(token); res.writeHead(204).end(); return; }
      if (signature === 'GET /api/orders') return json(res, 200, { orders: commerce.orders(user) });
      if (httpTools.has(signature)) return json(res, 200, callTool(commerce, user, httpTools.get(signature), method === 'GET' ? {} : await body(req)));
      const menu = /^\/api\/restaurants\/([^/]+)\/menu$/.exec(path);
      if (menu && method === 'GET') return json(res, 200, callTool(commerce, user, 'get_menu', { restaurant_id: decodeURIComponent(menu[1]) }));
      const order = /^\/api\/orders\/([a-z0-9-]+)(\/events|\/cancel)?$/i.exec(path);
      if (order && method === 'POST' && order[2] === '/cancel') return json(res, 200, commerce.cancel(user, { order_id: order[1] }));
      if (order && method === 'GET' && !order[2]) return json(res, 200, commerce.track(user, { order_id: order[1] }));
      if (order && method === 'GET' && order[2] === '/events') {
        let snapshot = commerce.track(user, { order_id: order[1] });
        const emit = stream(res);
        emit('order', snapshot);
        if (['DELIVERED', 'CANCELLED'].includes(snapshot.status)) { res.end(); return; }
        const timer = setInterval(() => {
          try {
            commerce.authenticate(token);
            const next = commerce.track(user, { order_id: order[1] });
            if (next.status !== snapshot.status) { snapshot = next; emit('order', snapshot); }
            if (['DELIVERED', 'CANCELLED'].includes(snapshot.status)) res.end();
          } catch { res.end(); }
        }, 1000);
        res.on('close', () => clearInterval(timer));
        return;
      }
      if (signature === 'POST /api/chat') {
        limit('chat:' + user.id, 45);
        const request = await body(req);
        if (typeof request?.message !== 'string' || !request.message.trim() || request.message.length > 1500 ||
            typeof request.conversation_id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(request.conversation_id)) {
          throw new Problem('INVALID_CHAT', 'Provide a message and conversation ID.');
        }
        if (active.has(user.id)) throw new Problem('CHAT_BUSY', 'Wait for the current message to finish.', 409);
        active.add(user.id);
        const emit = stream(res);
        try {
          const state = commerce.conversation(user, request.conversation_id);
          const result = await genie({
            commerce, user, message: request.message.trim(), state, emit,
            call: (name, args) => callTool(commerce, user, name, args)
          });
          commerce.saveConversation(user, request.conversation_id, result.state);
          for (const chunk of result.reply.match(/.{1,32}(?:\s|$)|\S+|\n/gu) ?? []) emit('delta', { text: chunk });
          emit('done', { reply: result.reply, choices: result.choices, metrics: result.metrics });
        } catch (error) {
          console.error('Genie request failed', error);
          emit('error', { message: 'Genie could not complete this message. Check your cart before retrying.' });
        } finally {
          active.delete(user.id);
          res.end();
        }
        return;
      }
      throw new Problem('NOT_FOUND', 'Endpoint not found.', 404);
    } catch (error) {
      if (res.headersSent || res.destroyed) { res.end(); return; }
      if (!(error instanceof Problem)) console.error('Request failed', error);
      if (error.status === 401) res.setHeader('www-authenticate', 'Bearer realm="twiggy"');
      json(res, error.status ?? 500, { code: error.code ?? 'INTERNAL_ERROR', message: error instanceof Problem ? error.message : 'The request could not be completed.' });
    }
  });
  return { server, commerce };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { server } = createApplication();
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log('Twiggy listening on port ' + port));
}
