import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
const file = fileURLToPath(new URL('./cutover-maintenance.mjs', import.meta.url));
const listen = async (server) => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const close = (server) => new Promise((resolve) => server.close(resolve));
const cleanEnv = { PATH: process.env.PATH, PORT: '10000' };
test('requires exact explicit marker and valid port', () => {
  for (const [marker, port] of [[undefined,'10000'],['other','10000'],['freeze',''],['freeze','abc'],['freeze','0'],['freeze','65536'],['freeze','4.2']]) {
    const env = {...cleanEnv,PORT:port,...(marker ? {CA_CUTOVER_MODE:marker} : {})};
    assert.equal(spawnSync(process.execPath,[file],{ env, timeout:3000 }).status,1);
  }
});
test('standalone maintenance endpoint, all app/callback methods reject, zero provider requests', async (t) => {
  let providerCalls = 0;
  const trap = createServer((_req,res) => { providerCalls++; res.end('not allowed'); });
  const providerPort = await listen(trap);
  t.after(() => close(trap));
  const fixture = createServer(); const port = await listen(fixture); await close(fixture);
  const trapURL = `http://127.0.0.1:${providerPort}`;
  const child = spawn(process.execPath,[file],{ env:{...cleanEnv,PORT:String(port),CA_CUTOVER_MODE:'freeze', DATABASE_URL:trapURL, OPENAI_BASE_URL:trapURL, TWILIO_API_URL:trapURL,TELNYX_API_URL:trapURL,STRIPE_API_URL:trapURL},stdio:['ignore','pipe','pipe']});
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child,'exit'); } });
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('guard startup timeout')),3000);
    child.stdout.on('data',(chunk) => { if(chunk.toString().includes('CALLINGAGENT_MAINTENANCE_WRITES_DISABLED')) { clearTimeout(timer); resolve(); } });
    child.once('exit',(code) => { clearTimeout(timer); reject(new Error(`guard exited before readiness: ${code}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  let res = await fetch(base+'/api/healthz');
  assert.equal(res.status,200); assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual(await res.json(),{status:'maintenance',application:'callingagent-cutover-guard',writes:'disabled'});
  res = await fetch(base+'/api/healthz',{method:'HEAD'}); assert.equal(res.status,200); assert.equal(await res.text(),'');
  const paths = ['/', '/api/healthz?query=1','/api/healthz/','/api/twilio/voice','/api/twilio/sms','/api/telnyx/webhook','/api/stripe/webhook','/api/login','/api/booking','/hidden'];
  for (const path of paths) for (const method of ['GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD']) {
    const flags = ['GET','HEAD'].includes(method)?{}:{body:'synthetic-payload'};
    res = await fetch(base+path,{method,...flags}); assert.equal(res.status,503,`${method} ${path}`); assert.equal(res.headers.get('retry-after'),'60'); assert.equal(res.headers.get('cache-control'),'no-store'); await res.text();
  }
  res = await fetch(base+'/api/healthz',{method:'POST',body:'synthetic'}); assert.equal(res.status,503); await res.text();
  for (const raw of ['GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n','CONNECT localhost:80 HTTP/1.1\r\nHost: localhost:80\r\n\r\n']) {
    const socket = createConnection({host:'127.0.0.1',port}); let response='';
    socket.setTimeout(3000,()=>socket.destroy(Error('socket timeout')));
    socket.on('data',c=>{response+=c.toString()}); await once(socket,'connect'); socket.write(raw); await once(socket,'end'); assert.match(response,/^HTTP\/1\.1 503/); assert.match(response,/Retry-After: 60/i);
  }
  const legacy = 'callingagent-cokp.onrender.com';
  const httpRead = (method, path, host, other = {}) => new Promise((resolve, reject) => {
    const q = request({hostname:'127.0.0.1',port,method,path,headers:{Host:host,...other}}, (reply) => {
      reply.resume(); reply.once('end', () => resolve({status:reply.statusCode,headers:reply.headers}));
    });
    q.once('error', reject); q.end();
  });
  const allowed = ['/api/market-intelligence/boc', '/', '/favicon.svg', '/favicon.ico'];
  for (const path of allowed) for (const method of ['GET','HEAD']) for (const query of ['', '?source=old&redirect=https://elsewhere.invalid/private']) {
    const reply = await httpRead(method,path+query,legacy);
    assert.equal(reply.status,307); assert.equal(reply.headers.location,'https://callingagent.ca'+path);
    assert.equal(reply.headers['cache-control'],'no-store'); assert.equal(reply.headers['content-length'],'0');
  }
  for (const path of allowed) for (const method of ['POST','PUT','PATCH','DELETE','OPTIONS']) {
    const reply = await httpRead(method,path,legacy); assert.equal(reply.status,503); assert.equal(reply.headers.location,undefined); assert.equal(reply.headers['retry-after'],'60');
  }
  for (const host of ['callingagent.ca','www.callingagent.ca',legacy+'.',legacy+':443',legacy.toUpperCase(),legacy+'.example.invalid','evil.invalid']) {
    for (const path of allowed) for (const method of ['GET','HEAD']) {
      const reply = await httpRead(method,path,host,{'X-Forwarded-Host':legacy}); assert.equal(reply.status,503); assert.equal(reply.headers.location,undefined);
    }
  }
  for (const path of ['/api/market-intelligence/boc/','/api/market-intelligence/%62oc','/api/market-intelligence/../market-intelligence/boc','//favicon.svg','/favicon.svg/','https://'+legacy+'/favicon.svg','/api/stripe/webhook','/api/twilio/sms','/api/telnyx/webhook','/api/healthz?x=1']) {
    const reply=await httpRead('GET',path,legacy); assert.equal(reply.status,503); assert.equal(reply.headers.location,undefined);
  }
  for (const method of ['GET','HEAD']) {
    const reply=await httpRead(method,'/api/healthz',legacy); assert.equal(reply.status,200); assert.equal(reply.headers.location,undefined);
  }
  for (const raw of ['GET /favicon.svg HTTP/1.1\r\nHost: '+legacy+'\r\nHost: evil.invalid\r\nConnection: close\r\n\r\n','GET /favicon.svg HTTP/1.1\r\nHost: '+legacy+'\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n','CONNECT localhost:80 HTTP/1.1\r\nHost: '+legacy+'\r\n\r\n']) {
    const socket = createConnection({host:'127.0.0.1',port}); let response='';
    socket.setTimeout(3000,()=>socket.destroy(Error('socket timeout')));
    socket.on('data',c=>{response+=c.toString()}); await once(socket,'connect'); socket.write(raw); await once(socket,'end'); assert.match(response,/^HTTP\/1\.1 503/); assert.doesNotMatch(response,/\r\nLocation:/i);
  }
  assert.equal(providerCalls,0);
});
