// Standalone maintenance process for a verified single-writer database cutover.
// Do not import any application, database, or provider modules here.
import { createServer } from 'node:http';

if (process.env.CA_CUTOVER_MODE !== 'freeze') {
  console.error('Refusing maintenance startup: CA_CUTOVER_MODE=freeze required');
  process.exit(1);
}
const rawPort = process.env.PORT || '';
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Refusing maintenance startup: valid PORT required');
  process.exit(1);
}
const legacyHost = 'callingagent-cokp.onrender.com';
const canonicalOrigin = 'https://callingagent.ca';
const legacyReadPaths = new Set(['/api/market-intelligence/boc', '/', '/favicon.svg', '/favicon.ico']);
const server = createServer((req, res) => {
  // Exact route and read-only methods only. Never pass through or queue requests.
  const health = req.url === '/api/healthz' && (req.method === 'GET' || req.method === 'HEAD');
  // Only the exact legacy Host is accepted. Do not trust forwarded host headers.
  // No decoding or normalization, no query forwarding, no arbitrary destination.
  const path = (req.url || '').split('?', 1)[0];
  const uniqueHost = req.rawHeaders.filter((header, index) => index % 2 === 0 && header.toLowerCase() === 'host').length === 1;
  const legacyRead = uniqueHost && req.headers.host === legacyHost
    && (req.method === 'GET' || req.method === 'HEAD') && legacyReadPaths.has(path);
  if (legacyRead) {
    res.writeHead(307, { Location: canonicalOrigin + path, 'Cache-Control': 'no-store', 'Connection': 'close', 'Content-Length': '0' });
    res.end();
    return;
  }
  const body = JSON.stringify(health
    ? { status: 'maintenance', application: 'callingagent-cutover-guard', writes: 'disabled' }
    : { status: 'maintenance', message: 'Temporarily unavailable; please retry shortly.' });
  res.writeHead(health ? 200 : 503, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Connection': 'close',
    ...(health ? {} : { 'Retry-After': '60' }),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
});
// Explicitly deny Upgrade and CONNECT; neither can reach real app handlers.
function denyTunnel(_req, socket) {
  socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nCache-Control: no-store\r\nRetry-After: 60\r\nContent-Length: 0\r\n\r\n');
}
server.on('upgrade', denyTunnel);
server.on('connect', denyTunnel);
server.on('error', () => { console.error('Maintenance listener failed'); process.exit(1); });
server.listen(port, '0.0.0.0', () => console.log('CALLINGAGENT_MAINTENANCE_WRITES_DISABLED'));
