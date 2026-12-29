import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';

const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const options = { windowsHide: true, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
const ps = (script) => execFileSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " + script], options).trim();

// Generate the TLS key without installing a trust root or modifying the certificate store.
export function certificate(directory) {
  const file = path.join(directory, 'desktop.pfx');
  if (!fs.existsSync(file)) {
    const encoded = ps([
      '$rsa = [Security.Cryptography.RSACng]::new(2048)',
      '$req = [Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=Baili Desktop",$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)',
      '$cert = $req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1),[DateTimeOffset]::Now.AddYears(5))',
      '[Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx, ""))',
      '$cert.Dispose()',
      '$rsa.Dispose()'
    ].join('; '));
    fs.writeFileSync(file, Buffer.from(encoded, 'base64'), { mode: 0o600, flag: 'wx' });
  }
  return { pfx: fs.readFileSync(file), passphrase: '', minVersion: 'TLSv1.2' };
}

export const randomId = (size = 18) => randomBytes(size).toString('base64url');
export const hash = (value) => createHash('sha256').update(value).digest('hex');

export function locateCodex() {
  const exact = process.env.BAILI_CODEX;
  if (exact) {
    if (!path.isAbsolute(exact) || !/\.exe$/i.test(exact) || !fs.statSync(exact, { throwIfNoEntry: false })?.isFile())
      throw new Error('请将 BAILI_CODEX 设置为 codex.exe 的完整路径。');
    return exact;
  }
  try {
    const location = ps('(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation');
    const app = path.join(location, 'app', 'resources', 'codex.exe');
    if (location && fs.existsSync(app)) return app;
  } catch { /* Fall back to the CLI on PATH. */ }
  for (const base of process.env.PATH.split(path.delimiter)) {
    const cli = path.join(base.replaceAll('"', ''), 'codex.exe');
    if (path.isAbsolute(cli) && fs.existsSync(cli)) return cli;
  }
  throw new Error('没有找到 Codex。请安装桌面版，或将 BAILI_CODEX 设为 codex.exe 完整路径。');
}

export function openLocal(target) {
  const child = spawn(path.join(system, 'explorer.exe'), [target], { windowsHide: true, stdio: 'ignore' });
  child.on('error', () => console.error('未能自动打开配对页或工作区，请从窗口中的地址手动打开。'));
  child.unref();
}

export function terminate(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    execFileSync(path.join(system, 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], { ...options, timeout: 4500 });
  } catch { child.kill(); }
}
