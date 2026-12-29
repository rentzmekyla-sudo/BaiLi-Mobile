import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomId, terminate } from './windows.mjs';

export const limits = { timeoutMinutes: 30, downloadMiB: 50, imageMiB: 8, retained: 30 };
const MiB = 1024 * 1024;
export function fail(code, message) {
  throw Object.assign(new Error(message), { httpCode: code });
}

export function saveJson(file, data) {
  const temp = file + '.' + randomId(6) + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}

function validImage(uri) {
  if (uri == null || uri === '') return null;
  const prefix = 'data:image/jpeg;base64,';
  if (typeof uri !== 'string' || !uri.startsWith(prefix)) fail(400, '仅支持 JPEG 图片。');
  const content = uri.slice(prefix.length);
  if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(content)) fail(400, '图片编码无效。');
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > limits.imageMiB * MiB) fail(413, '图片请控制在 8 MB 以内。');
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) fail(400, '图片格式有误。');
  return bytes;
}

function folder(parent, name, create = false) {
  const dir = path.join(parent, name);
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(dir) !== dir)
    throw new Error('工作目录不可使用链接或重定向。');
  return dir;
}

function outputDir(root, id, create = false) {
  return folder(folder(root, 'outputs', create), id, create);
}

function checkFile(dir, name) {
  if (!name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name.startsWith('.') || /[. ]$/.test(name)) return null;
  const file = path.join(dir, name);
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || fs.realpathSync.native(file) !== file) return null;
  return { file, st };
}

function collect(root, job) {
  const dir = outputDir(root, job.id);
  let limited = false;
  for (const name of fs.readdirSync(dir)) {
    if (job.files.length >= 50) { limited = true; break; }
    try {
      const item = checkFile(dir, name);
      if (!item) continue;
      if (item.st.size > limits.downloadMiB * MiB) { limited = true; continue; }
      job.files.push({ id: randomId(), name, size: item.st.size });
    } catch { /* Ignore files that vanished while collecting. */ }
  }
  if (limited) job.text += '\n\n手机最多显示 50 个文件，单件上限 50 MB。其余文件请在电脑工作区查看。';
}

function describeProblem(detail) {
  if (/502|503|504|bad gateway/i.test(detail))
    return '模型服务暂时无法完成请求，请稍后重试。已生成的文件仍在工作区。';
  if (/unauthorized|401|invalid_api_key|authentication|login required/i.test(detail))
    return '电脑的模型登录或 API 配置不可用，请先在电脑上检查 Codex。';
  if (/429|quota|rate limit/i.test(detail))
    return '电脑的模型额度不足或请求过于频繁，请检查 API 用量。';
  if (/sandbox|permission denied|access is denied|os error 5/i.test(detail))
    return '电脑的工作区权限或 Codex 沙盒初始化失败，请在电脑上检查后重试。';
  if (/stream disconnected|network|timed out|connection|failed to connect/i.test(detail))
    return '电脑连接模型服务失败，请检查电脑网络和 API 地址。';
  return '电脑上的 Codex 未完成任务，请在电脑上确认模型可用后重试。';
}

export class Jobs {
  constructor({ directory, workspace, cli, launch = spawn }) {
    this.file = path.join(directory, 'tasks.json');
    this.root = workspace;
    this.cli = cli;
    this.launch = launch;
    this.running = null;
    this.list = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
    for (const job of this.list) {
      if (job.status === 'running') Object.assign(job, { status: 'error', error: '电脑服务已中断，请重新发送任务。' });
    }
  }
  persist() { saveJson(this.file, this.list); }
  lookup(id) {
    return this.list.find(job => job.id === id) || fail(404, '未找到任务，请在电脑工作区查看文件。');
  }
  download(id, fileId, res) {
    const job = this.lookup(id);
    const item = job.files.find(f => f.id === fileId);
    if (!item) fail(404, '未找到文件。');
    let fd;
    try {
      const found = checkFile(outputDir(this.root, job.id), item.name);
      if (!found) fail(404, '文件已被移动或替换。');
      fd = fs.openSync(found.file, 'r');
      const st = fs.fstatSync(fd);
      if (st.ino !== found.st.ino || st.dev !== found.st.dev || st.nlink !== 1 || !st.isFile() ||
          st.size !== item.size || st.size > limits.downloadMiB * MiB) fail(409, '文件已变更，请在电脑上查看。');
      const data = fs.createReadStream(found.file, { fd, end: Math.max(0, st.size - 1) });
      fd = undefined;
      res.writeHead(200, { 'Content-Length': st.size, 'Content-Type': 'application/octet-stream' });
      data.on('error', () => res.destroy());
      res.on('close', () => data.destroy());
      data.pipe(res);
    } catch (err) {
      if (fd != null) fs.closeSync(fd);
      if (err.httpCode) throw err;
      fail(404, '文件不存在或无法读取。');
    }
  }
  submit({ prompt, image }) {
    if (this.running) fail(409, '电脑上还有一个任务正在执行，请稍后再试。');
    if (typeof prompt !== 'string' || !prompt.trim()) fail(400, '请填写任务内容。');
    if (prompt.length > 120000) fail(413, '任务内容过长，请缩短消息或新建会话。');
    const bytes = validImage(image);
    const id = randomId(12);
    outputDir(this.root, id, true);
    let photo;
    if (bytes) {
      photo = path.join(folder(this.root, 'inputs', true), id + '.jpg');
      fs.writeFileSync(photo, bytes, { flag: 'wx' });
    }
    const job = { id, status: 'running', progress: ['已收到任务'], text: '', files: [] };
    this.list = [job, ...this.list.slice(0, limits.retained - 1)];
    this.persist();
    const destination = 'outputs/' + id + '/';
    const context = [
      '这是来自白璃手机端的任务。以当前工作区为根目录，处理用户的最后一条请求。',
      '本次任务供手机下载的文件请放在 ' + destination + ' 目录的第一层，单件不超过 50 MiB。',
      '中间文件另放在 work/。需要交付文件时在最终回复中写明文件名，手机会另行展示下载按钮。',
      '用户消息：', prompt
    ].join('\n');
    const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'workspace-write',
      '--effort', 'high', '--no-subagents', '--no-read-memories',
      '--color', 'never', '--cd', this.root, ...(photo ? ['--image', photo] : []), '-'];
    const child = this.launch(this.cli, args, {
      cwd: this.root, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']
    });
    const task = this.running = { job, child, start: Date.now() };
    console.log('收到手机任务：' + id);
    let detail = '';
    const progress = label => {
      if (job.progress.at(-1) !== label) job.progress.push(label);
      if (job.progress.length > 40) job.progress.shift();
    };
    const finish = (status, error) => {
      if (this.running !== task) return;
      clearTimeout(task.timer);
      this.running = null;
      job.status = status;
      if (error) job.error = error;
      if (status === 'done') {
        try { collect(this.root, job); }
        catch { job.text += '\n\n未找到交付目录，请在电脑上查看结果。'; }
        progress('任务完成');
      } else {
        progress(status === 'cancelled' ? '任务已取消' : '任务已中断');
      }
      console.log(id + '：' + (job.error || job.progress.at(-1)));
      try { this.persist(); } catch { console.error('保存任务记录失败，请检查磁盘。'); }
    };
    task.stop = error => {
      terminate(child);
      finish(error ? 'error' : 'cancelled', error);
    };
    task.timer = setTimeout(() => task.stop('任务超过 30 分钟，已停止。'), limits.timeoutMinutes * 60000);
    child.on('error', () => finish('error', '启动 Codex 失败，请确认电脑已安装并能运行 Codex。'));
    child.on('close', code => {
      if (code === 0 && job.text) finish('done');
      else finish('error', describeProblem(detail));
    });
    child.stderr.setEncoding('utf8').on('data', data => { detail = (detail + data).slice(-8000); });
    child.stdin.on('error', () => {});
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (this.running !== task) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event?.type === 'turn.started') progress('正在分析任务');
      if (event?.type === 'turn.failed' || event?.type === 'error')
        detail = (detail + String(event.error?.message || event.message || '')).slice(-8000);
      const item = event?.item;
      if (event?.type === 'item.started') {
        const labels = {
          command_execution: '正在执行命令', file_change: '正在编辑文件', mcp_tool_call: '正在调用工具',
          web_search: '正在查找资料', agent_message: '正在整理回复', todo_list: '正在规划步骤'
        };
        if (Object.hasOwn(labels, item?.type)) progress(labels[item.type]);
      }
      if (event?.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string')
        job.text = item.text.slice(0, 150000);
    });
    child.stdin.end(context, 'utf8');
    return { id };
  }
  cancel(id) {
    if (this.running && this.running.job.id === id) this.running.stop();
    else this.lookup(id);
  }
}
