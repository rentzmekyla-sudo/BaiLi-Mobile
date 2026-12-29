import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(source, '../pc');
const pluginFiles = ['avatar.png', 'server.mjs', 'control.mjs', 'service.mjs', 'skills/baili-mobile/SKILL.md'];
const pcFiles = [
  'bridge.mjs', 'jobs.mjs', 'windows.mjs', 'index.html', 'dashboard.js', 'style.css', 'avatar.webp',
  'vendor/qrcode.mjs', 'vendor/qrcode-LICENSE', 'vendor/LICENSE',
  ...['chevron-down', 'circle-check', 'copy', 'folder-open', 'monitor', 'qr-code', 'refresh-cw',
    'smartphone', 'square', 'unplug', 'wifi'].map(name => 'vendor/icons/' + name + '.svg')
];

function checkPackage() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('请先安装 Node.js 24 LTS。');
  for (const [root, names] of [[desktop, pcFiles], [source, [...pluginFiles, 'plugin.json', 'marketplace.json']]]) {
    for (const name of names) {
      if (!fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })?.isFile())
        throw Error('缺少 ' + name + '。请完整解压安装包，确保 plugin 和 pc 是同级目录。');
    }
  }
  const bridge = fs.readFileSync(path.join(desktop, 'bridge.mjs'), 'utf8');
  if (!bridge.includes('/plugin/status') || !bridge.includes('/plugin/stop'))
    throw Error('电脑端版本不匹配，请使用同一安装包里的 pc 目录。');
}

export function prepare(market) {
  checkPackage();
  const dir = path.join(market, 'plugins/baili-mobile');
  const copy = (src, dest) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  };
  for (const item of pluginFiles) copy(path.join(source, item), path.join(dir, item));
  for (const item of pcFiles) copy(path.join(desktop, item), path.join(dir, 'pc', item));
  copy(path.join(source, 'plugin.json'), path.join(dir, '.codex-plugin/plugin.json'));
  copy(path.join(source, 'marketplace.json'), path.join(market, '.agents/plugins/marketplace.json'));
  const server = {
    command: process.execPath,
    args: [path.join(dir, 'server.mjs')],
    cwd: dir,
    env_vars: ['LOCALAPPDATA', 'CODEX_HOME', 'SystemRoot', 'APPDATA', 'USERPROFILE', 'BAILI_JOB', 'BAILI_CODEX'],
    startup_timeout_sec: 10,
    tool_timeout_sec: 45
  };
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({mcpServers:{baili_mobile:server}}, null, 2) + '\n');
}

async function install() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
    throw Error('请在 Windows 电脑上安装此插件。');
  if (process.env.BAILI_JOB === '1') throw Error('请直接在电脑上运行安装器。');
  checkPackage();
  const { locateCodex } = await import('../pc/windows.mjs');
  const cli = locateCodex();
  const market = path.join(process.env.LOCALAPPDATA, 'Baili', 'Plugins', 'baili-local');
  const run = (args, stdio = 'inherit') => execFileSync(cli, ['plugin', ...args], {
    windowsHide: true, stdio, cwd: source
  });
  try {
    run(['marketplace', 'add', '--help'], 'ignore');
    run(['add', '--help'], 'ignore');
  } catch {
    throw Error('当前 Codex 不支持本地插件安装。请更新 Codex 后重试。');
  }
  prepare(market);
  console.log('本地插件目录：' + market);
  run(['marketplace', 'add', market]);
  run(['add', 'baili-mobile@baili-local']);
  console.log('白璃手机助手安装成功。请重启 Codex，在新对话中说「打开白璃手机助手」。');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await install();
  } catch (error) {
    console.error('安装未完成：' + error.message);
    process.exitCode = 1;
  }
}
