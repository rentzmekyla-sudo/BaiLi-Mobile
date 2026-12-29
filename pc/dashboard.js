const el = id => document.getElementById(id);
const msg = (id, value) => { if (el(id).textContent !== value) el(id).textContent = value; };
const token = document.querySelector('meta[name=baili]').content;
let latest, active, networkList, manual, noticeTimer, stopped = false;
function notice(s, persistent) {
  clearTimeout(noticeTimer);
  msg('notice', s);
  el('notice').hidden = !s;
  if (s && !persistent) noticeTimer = setTimeout(() => notice(''), 6000);
}
function show(s) {
  const paired = !!s.pairedAt, pair = s.pair, offline = paired && !s.ready;
  const key = JSON.stringify([s.addresses, paired, s.address]);
  if (networkList !== key) {
    networkList = key;
    const list = el('network'), previous = list.value;
    list.replaceChildren();
    for (const i of s.addresses) list.add(new Option(i.label + ' · ' + i.address, i.address));
    if (offline && !s.addresses.some(i => i.address === s.address))
      list.add(new Option(s.address + '（已断开）', s.address));
    if (paired || s.addresses.some(i => i.address === s.address)) list.value = s.address;
    else if (s.addresses.some(i => i.address === previous)) list.value = previous;
    if (!list.options.length) list.add(new Option('未找到可用的局域网', ''));
  }
  if (pair && latest?.pair?.raw !== pair.raw) el('network').value = s.address;
  el('network').disabled = paired || !s.addresses.length;
  const valid = pair && pair.until > Date.now() && el('network').value === s.address;
  const ready = paired && !offline;
  msg('status', offline ? '等待网络' : paired ? '已配对' : valid ? '等待扫码' : '未配对');
  el('status').className = ready ? 'ready' : '';
  msg('name', s.name);
  msg('title', ready ? '工作模式已就绪' : offline ? '电脑网络已变化' : '连接手机');
  msg('description', ready ? '上次配对：' + new Date(s.pairedAt).toLocaleString('zh-CN') :
    offline ? '原网络不可用。更换网络需要重新配对。' :
    valid ? '配对码仅限一台手机使用。' :
    '仅限同一局域网。配对后允许手机向 Codex 提交任务。');
  el('new').hidden = paired;
  el('new').disabled = !el('network').value;
  el('new').querySelector('span').textContent = valid ? '刷新' : '生成配对码';
  el('new').querySelector('img').src = valid ? '/refresh-cw.svg' : '/qr-code.svg';
  el('reconnect').hidden = !offline;
  el('revoke').hidden = !paired;
  el('copy').hidden = !valid;
  el('manual').hidden = !valid || manual !== pair.raw;
  if (el('manual').hidden) el('manual').value = manual = '';
  el('qr').hidden = !valid;
  if (valid && el('qr').src !== pair.src) el('qr').src = pair.src;
  if (!valid) el('qr').removeAttribute('src');
  el('device').hidden = !!valid;
  el('device').src = ready ? '/circle-check.svg' : '/smartphone.svg';
  msg('open', s.workspace);
  msg('task', s.current?.note || '暂无任务');
  el('cancel').hidden = s.current?.status !== 'running';
  latest = s;
  tick();
}
function tick() {
  if (!latest) return;
  const remain = Math.ceil((latest.pair?.until - Date.now()) / 1000);
  if (!el('qr').hidden && remain <= 0) return show(latest);
  msg('timer', !el('qr').hidden ? '配对码有效期 ' + Math.floor(remain / 60) + ':' + String(remain % 60).padStart(2, '0') :
    latest.pairedAt ? latest.ready ? '已配对 1 台手机' : '网络已断开' : '等待生成配对码');
}

async function run(action = 'state') {
  if (stopped) return;
  if (active) {
    if (action === 'state') return;
    await active;
    if (active) return;
  }
  active = (async () => {
    try {
      const response = await fetch('/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Baili': token },
        body: JSON.stringify({ address: el('network').value, id: latest?.current?.id }),
        signal: AbortSignal.timeout(9000)
      });
      const data = await response.json();
      if (!response.ok) return notice(data.error, response.status === 403);
      if (data.stopped) {
        stopped = true;
        latest = undefined;
        document.querySelectorAll('button,select').forEach(b => b.disabled=true);
        el('qr').removeAttribute('src');
        el('qr').hidden = el('manual').hidden = true;
        el('manual').value = '';
        msg('status','已停止');
        msg('title','电脑端已停止');
        msg('timer','');
        msg('description','配对信息已保留。下次可在 Codex 中重新打开白璃手机助手。');
        notice('');
        return;
      }
      if (el('status').textContent === '已离线' || action !== 'state') notice('');
      show(data);
    } catch {
      msg('status', '已离线');
      el('status').className = '';
      el('qr').hidden = el('copy').hidden = el('manual').hidden = true;
      notice('电脑端已离线，可在 Codex 里重新打开白璃手机助手。', true);
    }
  })();
  await active;
  active = null;
}
el('network').onchange = () => show(latest);
el('copy').onclick = async () => {
  if (!latest?.pair || latest.pair.until <= Date.now()) return;
  const raw = latest.pair.raw;
  try {
    await navigator.clipboard.writeText(raw);
    const label = el('copy').querySelector('span');
    label.textContent = '已复制';
    setTimeout(() => { label.textContent = '复制配对码'; }, 2000);
  } catch {
    el('manual').value = manual = raw;
    el('manual').hidden = false;
    el('manual').select();
  }
};
for (const action of ['open','new','revoke','reconnect','cancel','stop']) {
  el(action).onclick = () => {
    if (action === 'revoke' && !confirm('解除配对会停止正在执行的任务，继续吗？')) return;
    if (action === 'cancel' && !confirm('停止本次任务？')) return;
    run(action);
  };
}
run();
setInterval(tick, 1000);
setInterval(() => run(), 2200);
