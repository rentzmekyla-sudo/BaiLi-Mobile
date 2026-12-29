import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { certificate, hash, locateCodex, openLocal, randomId } from './windows.mjs';
import { Jobs, saveJson, fail } from './jobs.mjs';
import qrcode from './vendor/qrcode.mjs';

const desktop = fileURLToPath(new URL('.', import.meta.url));
const jsonType = 'application/json; charset=utf-8';
const localhost = '127.0.0.1';
const lifetime = 180000;
function networks() {
  const choices = [];
  for (const [label, interfaces] of Object.entries(os.networkInterfaces())) {
    for (const { address, family, internal } of interfaces || []) {
      if (family !== 'IPv4' || internal) continue;
      const [a,b] = address.split('.').map(Number);
      if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
          || (a === 100 && b >= 64 && b <= 127)) {
        choices.push({ label, address });
      }
    }
  }
  const order = ({ label }) => /wi-?fi|wlan|无线/i.test(label) ? 0 :
    /vmware|virtual|wsl|vEthernet|docker|hyper-v/i.test(label) ? 2 : 1;
  return choices.sort((a,b) => order(a) - order(b));
}

function send(res, data, status = 200, type = jsonType) {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === jsonType ? JSON.stringify(data) : data);
}

function handler(route) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; img-src 'self' data:");
    try {
      await route(req, res);
    } catch (err) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!err.httpCode) console.error('本地服务错误：' + (err.code || err.name));
      send(res, { error: err.httpCode ? err.message : '电脑服务出错，请检查电脑上的运行窗口。' }, err.httpCode || 500);
    }
  };
}

async function receive(req, max = 4096) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, '请求格式不正确。');
  if (Number(req.headers['content-length']) > max) fail(413, '请求过大。');
  const chunks = [];
  let n = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((n += chunk.length) > max) fail(413, '请求过大。');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, '无法读取请求。');
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

const same = (a,b) => typeof a === 'string' && typeof b === 'string' &&
  timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));

export async function start({ directory, cli, launch, interfaces = networks, adminPort = 17854, phonePort = 17855 }) {
  fs.mkdirSync(directory, { recursive: true });
  const local = fs.realpathSync.native(directory);
  const workspace = path.join(local, 'workspace');
  if (!fs.existsSync(workspace)) fs.mkdirSync(workspace);
  if (fs.lstatSync(workspace).isSymbolicLink() || fs.realpathSync.native(workspace) !== workspace)
    throw new Error('请确保工作区为独立目录。');
  const jobs = new Jobs({ directory: local, workspace, cli, launch });
  const options = certificate(local);
  const pin = hash(tls.createSecureContext(options).context.getCertificate());
  const file = path.join(local, 'connection.json');
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const info = { name: os.hostname(), workspace };
  const xsrf = randomId(32);
  let mobile, pair, url, origin, changing = false;
  let stopping = false;

  function authorize(req) {
    const token = req.headers.authorization;
    if (!config.tokenHash || !/^Bearer [\w-]+$/.test(token) || !same(hash(token.slice(7)), config.tokenHash))
      fail(401, '配对已失效，请在电脑上重新配对。');
  }

  const phone = handler(async (req, res) => {
    if (stopping) fail(503, '电脑端正在停止。');
    if (req.headers.origin || !url || req.socket.localAddress !== mobile.address()?.address) fail(403, '连接已变更。');
    const route = req.url;
    if (req.method === 'POST' && route === '/pair') {
      const { code } = await receive(req);
      if (!pair || pair.until <= Date.now() || !same(code, pair.code) || config.tokenHash)
        fail(403, '配对码已过期或已使用，请在电脑上重新生成。');
      const token = randomId(32);
      pair = undefined;
      config.tokenHash = hash(token);
      config.pairedAt = Date.now();
      saveJson(file, config);
      return send(res, { ...info, token });
    }
    authorize(req);
    if (req.method === 'GET' && route === '/status')
      return send(res, { ...info, running: jobs.running?.job.id || null });
    if (req.method === 'POST' && route === '/jobs') {
      const body = await receive(req, 12 * 1024 * 1024);
      if (stopping) fail(503, '电脑端正在停止。');
      authorize(req);
      return send(res, jobs.submit(body));
    }
    const job = /^\/jobs\/([\w-]+)(?:\/files\/([\w-]+))?$/.exec(route);
    if (!job) fail(404, '找不到此地址。');
    if (req.method === 'GET' && job[2]) return jobs.download(job[1], job[2], res);
    if (!job[2] && ['GET', 'DELETE'].includes(req.method)) {
      if (req.method === 'DELETE') jobs.cancel(job[1]);
      return send(res, jobs.lookup(job[1]));
    }
    fail(405, '不支持此操作。');
  });

  function unbind() {
    pair = url = undefined;
    mobile?.close();
    mobile?.closeAllConnections();
    mobile = undefined;
  }

  function state() {
    if (pair && pair.until <= Date.now()) pair = undefined;
    const current = jobs.running?.job || jobs.list[0];
    return { ...info, addresses: interfaces(), address: config.address || '', ready: !!url,
      pairedAt: config.pairedAt, pair: pair && { until: pair.until, raw: pair.raw, src: pair.src },
      current: current && { id: current.id, status: current.status, note: current.error || current.progress.at(-1) } };
  }

  async function bind(address) {
    if (changing) fail(409, '正在切换网络。');
    if (!interfaces().some(i => i.address === address)) fail(400, '请连接局域网并选择可用的网络。');
    if (config.tokenHash && config.address !== address) fail(409, '请先解除原手机配对。');
    if (config.address === address && url) return;
    changing = true;
    try {
      unbind();
      mobile = https.createServer({ ...options, requestTimeout: 45000, headersTimeout: 12000 }, phone);
      const port = await listen(mobile, address, phonePort);
      config.address = address;
      url = 'https://' + address + ':' + port;
      saveJson(file, config);
    } catch {
      unbind();
      fail(409, '无法启用此地址，请检查网络和端口 ' + phonePort + '。');
    } finally {
      changing = false;
    }
  }

  async function issue(address) {
    if (config.tokenHash) fail(409, '请先解除现有配对。');
    await bind(address);
    const code = randomId(24);
    const raw = JSON.stringify({ v: 1, url, pin, code });
    const qr = qrcode(0, 'M');
    qr.addData(raw);
    qr.make();
    pair = { code, raw, src: qr.createDataURL(5, 20), until: Date.now() + lifetime };
  }

  const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']],
    ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
    ['/avatar.webp', ['avatar.webp', 'image/webp']]
  ]);
  for (const name of fs.readdirSync(path.join(desktop, 'vendor', 'icons'))) {
    if (/^[a-z-]+\.svg$/.test(name)) assets.set('/' + name, ['vendor/icons/' + name, 'image/svg+xml']);
  }
  const admin = http.createServer(handler(async (req, res) => {
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) fail(403, '仅供本机使用。');
    if (req.method === 'GET' && req.url === '/plugin/status') {
      return send(res, { app: 'baili-mobile/1', paired: !!config.tokenHash,
        ready: !!url && interfaces().some(i => i.address === config.address),
        busy: !!jobs.running, waiting: !!pair && pair.until > Date.now() });
    }
    if (req.method === 'POST' && req.url === '/plugin/stop' && !req.headers.origin &&
        req.headers['x-baili-plugin'] === 'baili-mobile/1') return shutdown(res);
    if (req.method === 'GET' && assets.has(req.url)) {
      const [name, mime] = assets.get(req.url);
      const bytes = fs.readFileSync(path.join(desktop, name));
      return send(res, name === 'index.html' ? bytes.toString().replace('__CSRF__', xsrf) : bytes, 200, mime);
    }
    if (req.method !== 'POST' || req.headers.origin !== origin || !same(req.headers['x-baili'], xsrf)) fail(403, '请刷新电脑配对页。');
    const body = await receive(req);
    switch (req.url) {
      case '/stop': return shutdown(res);
      case '/state': break;
      case '/new': await issue(body.address); break;
      case '/reconnect': await bind(config.address); break;
      case '/revoke':
        if (changing) fail(409, '正在切换网络。');
        jobs.running?.stop();
        delete config.tokenHash;
        delete config.pairedAt;
        unbind();
        saveJson(file, config);
        break;
      case '/cancel': jobs.cancel(body.id); break;
      case '/open': openLocal(workspace); break;
      default: fail(404, '地址无效。');
    }
    send(res, state());
  }));

  origin = 'http://' + localhost + ':' + await listen(admin, localhost, adminPort);
  if (config.address && config.tokenHash) {
    try { await bind(config.address); } catch (e) { console.warn(e.message); }
  }
  function shutdown(res) {
    if (changing || jobs.running) fail(409, '电脑正在处理任务或切换网络，请稍后再停止。');
    stopping = true;
    res.setHeader('Connection', 'close');
    res.once('finish', close);
    send(res, { stopped: true });
  }
  function close() {
    jobs.running?.stop();
    unbind();
    admin.close();
    admin.closeAllConnections();
  }
  return { origin, close };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('请安装 Node.js 22 或更新版本。');
    const app = await start({ directory: path.join(process.env.LOCALAPPDATA, 'Baili'), cli: locateCodex() });
    console.log('白璃 · 电脑端   ' + app.origin + '\n请保持此窗口开启。按 Ctrl+C 结束服务并停止当前任务。');
    openLocal(app.origin);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.once(signal, () => app.close());
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? '本机端口 17854 已在使用，请检查是否已启动白璃电脑端。' : '启动失败：' + e.message);
    process.exitCode = 1;
  }
}
