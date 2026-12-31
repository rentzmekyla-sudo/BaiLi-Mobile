'use strict';
let ledgerScope='here', ledgerView=0, ledgerModels=[];
const validCount=n=>Number.isSafeInteger(n)&&n>=0;
const usedKeys=['input','output','total','cached','reasoning'];
const feeSettings=()=>pref.ledgerRates||{prices:{},multiplier:1};
const countText=n=>validCount(n)?n.toLocaleString('en-US'):'—';
const compactCount=n=>{
  if(!validCount(n))return '—';
  const unit=n>=1e9?'B':n>=1e6?'M':n>=1000?'k':'';
  return unit?Number((n/({k:1e3,M:1e6,B:1e9})[unit]).toPrecision(3))+unit:String(n);
};
const percent=(a,b)=>Number((100*a/b).toFixed(1))+'%';
function recordUse(t,task,usage={}){
  const image=task.method==='generate';
  const record={id:task.key,kind:image?'image':'chat',time:task.time||Date.now(),
    model:usage?.model||task.model||''};
  if(image)record.images=1;
  else rememberRequest(t,task.trace);
  if(!image&&task.trace){
    const prev=[...(t.ledger||[])].reverse().find(r=>r.kind==='chat');
    const trace=record.trace={...task.trace};
    if(prev?.trace&&task.trace.start!=null&&prev.trace.start!=null){
      trace.shifted=trace.start>prev.trace.start;
      trace.restored=trace.start<prev.trace.start;
      trace.changed=trace.toolsChanged??(trace.mode!==prev.trace.mode);
    }
  }
  for(const k of usedKeys)if(validCount(usage?.[k]))record[k]=usage[k];
  if(validCount(usage?.cacheWrite)){
    record.cacheWrite=usage.cacheWrite;
    if(usage.cacheWriteStandalone)record.cacheWriteStandalone=true;
  }
  if(Number.isFinite(usage?.cost)&&usage.cost>=0&&/^[A-Z]{3}$/.test(usage.currency)){
    record.cost=usage.cost;record.currency=usage.currency;
  }
  // The phase and its receipt are committed together by phase() or run() before acknowledgement.
  const rows=t.ledger||(t.ledger=[]);
  if(rows.some(x=>x.id===task.key))return;
  rows.push(record);
  if(t===current)ledgerBar(t);
}
function summarize(items){
  const stats={input:null,output:null,cached:null,reasoning:null,base:0,images:0,missing:0,unknownCache:0};
  for(const r of items){
    if(r.kind==='image'){ stats.images+=r.images;continue; }
    if(r.input==null||r.output==null)stats.missing++;
    for(const k of ['input','output','reasoning'])if(validCount(r[k]))stats[k]+=r[k];
    if(validCount(r.input)&&validCount(r.cached)&&r.cached<=r.input){
      stats.cached+=r.cached;stats.base+=r.input;
    }else stats.unknownCache++;
  }
  stats.hit=stats.base?percent(stats.cached,stats.base):'—';
  return stats;
}
function contextUsage(records){
  const r=records.filter(x=>x.kind==='chat').pop();
  if(!r)return {};
  const size=r.total??(r.input!=null&&r.output!=null?r.input+r.output:null);
  const limit=feeSettings().limits?.[r.model];
  return {size,limit,model:r.model};
}
function ledgerBar(t){
  const btn=$('#usageBar');
  btn.hidden=t.mode!=='chat';
  if(btn.hidden)return;
  const entries=t.ledger||[],s=summarize(entries);
  const {size,limit}=contextUsage(entries);
  const ratio=validCount(size)&&limit?Math.round(100*size/limit):null;
  const context=ratio==null?compactCount(size):ratio>100?'&gt;100%':ratio+'%';
  const meter=ratio==null?'':'<i style="--fill:'+Math.min(100,ratio)+'%"></i>';
  btn.innerHTML='<span class="usageLine"><span>输入 <b>'+compactCount(s.input)+'</b></span>'+
    '<span>输出 <b>'+compactCount(s.output)+'</b></span>'+
    '<span>缓存<em>命中</em> <b>'+s.hit+'</b></span>'+
    '<span>'+meter+'上下文 <b>'+context+'</b></span>'+icon('chevron-right')+'</span>';
  btn.setAttribute('aria-label','打开白璃的小账本，'+btn.innerText);
}
function refreshLedger(t){
  if(t===current)ledgerBar(t);
  if(modal==='ledger'&&(ledgerScope==='all'||t===current))openLedger(ledgerScope,true).catch(warn);
}
function money(n,currency){
  if(n==null||!Number.isFinite(n))return '—';
  const unit=currency==='CNY'?'¥':currency==='USD'?'$':(currency||'')+' ';
  if(n>0&&n<0.000001)return '&lt;'+esc(unit)+'0.000001';
  return esc(unit)+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:n<0.01?6:4});
}
function quoteRow(record){
  const amount=record.estimate!==undefined?record.estimate:BailiPricing.quote(record,feeSettings());
  const actual=record.cost!=null;
  const currency=actual?record.currency:'USD';
  const label=amount==null?'未计价':(actual?'实报 ':'估算 ')+money(amount,currency);
  return {amount,currency,actual,label};
}
function feesHTML(items){
  const actual=new Map();
  let estimate=null,missing=0;
  for(const r of items){
    const q=quoteRow(r);
    if(q.amount==null)missing++;
    else if(q.actual)actual.set(q.currency,(actual.get(q.currency)||0)+q.amount);
    else estimate+=q.amount;
  }
  const amounts=[...actual].map(([unit,cost])=>'<div>接口实报<strong>'+money(cost,unit)+'</strong></div>');
  if(estimate!=null)amounts.push('<div>参考估算<strong>'+money(estimate,'USD')+'</strong></div>');
  if(!amounts.length)amounts.push('<div>本地费用<strong>'+(items.length?'未计价':'暂无记录')+'</strong></div>');
  const missingInfo=missing?'<small>'+missing+' 笔未计价</small>':'';
  return '<div class="billCosts">'+amounts.join('')+missingInfo+'</div>';
}
function summaryHTML(items,all){
  const s=summarize(items),{size,limit}=contextUsage(items);
  const metric=(label,value)=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>';
  const context=all?'':metric('最近上下文',countText(size)+(limit&&size!=null?' / '+countText(limit):''));
  const note=s.missing?' · '+s.missing+' 笔收发用量不完整':'';
  return feesHTML(items)+'<dl class="billStats">'+metric('输入',countText(s.input))+metric('输出',countText(s.output))+
    metric('缓存命中',s.hit)+metric('已缓存',countText(s.cached))+metric('推理',countText(s.reasoning))+
    metric('生图',s.images+' 张')+'</dl>'+
    (context?'<dl class="billContext">'+context+'</dl>':'')+
    '<small>缓存已含在输入中'+note+'。'+(s.unknownCache?s.unknownCache+' 笔缺少有效缓存数据，未计入命中率。':'')+'</small>';
}
function cacheDetail(r){
  const trace=r.trace;
  const valid=validCount(r.input)&&validCount(r.cached)&&r.cached<=r.input;
  const notes=[valid?'缓存 '+countText(r.cached)+(r.input?'（'+percent(r.cached,r.input)+'）':''):
    r.cached==null?'缓存未返回':'缓存 '+countText(r.cached)+'（未计入比例）'];
  if(r.cacheWrite!=null)notes.push('写入 '+countText(r.cacheWrite));
  if(trace?.shifted)notes.push('历史起点后移');
  else if(trace?.restored)notes.push('历史起点前移');
  else if(trace?.trimmed)notes.push('历史受限');
  if(trace?.changed)notes.push('工具切换');
  if(trace?.routed)notes.push('已发缓存标识');
  const summary='<small>'+notes.join(' · ')+'</small>';
  if(!trace?.endpoint)return summary;
  const rows=[trace.endpoint==='responses'?'Responses · instructions':'Chat Completions · system'];
  const cause={messages:'消息数',files:'附件',text:'文本长度'}[trace.limit];
  if(cause)rows.push('本轮历史受限：'+cause);
  if(trace.same!=null){
    rows.push('与上轮开头相同的完整消息：'+trace.same+' 条，正文 '+countText(trace.chars)+' 字符');
    rows.push([trace.introChanged?'固定提示有变':'固定提示相同',trace.toolsChanged?'工具有变':'工具相同',
      trace.keyChanged?'缓存标识有变':trace.routed?'标识相同':'未发标识'].join(' · '));
    if(trace.routeChanged)rows.push('接口、服务地址或请求模型有变');
  }else rows.push('暂无可对比的上轮请求');
  return summary+'<details class="cacheCheck"><summary>缓存详情</summary>'+
    rows.map(line=>'<small>'+esc(line)+'</small>').join('')+'</details>';
}
function detailRow(r){
  const when=new Date(r.time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const img=r.kind==='image';
  const type=img?'生图':'聊天';
  const qty=img?r.images+' 张':r.input==null&&r.output==null?(r.total==null?'未返回用量':'共 '+countText(r.total)+' tokens'):
    '输入 '+countText(r.input)+' · 输出 '+countText(r.output)+(r.reasoning!=null?' · 推理 '+countText(r.reasoning):'');
  return '<li><div><b>'+type+'</b><time>'+esc(when)+'</time><strong>'+quoteRow(r).label+'</strong></div>'+
    (ledgerScope==='all'?'<span class="billFrom">'+esc(r.title||'新对话')+'</span>':'')+
    '<span>'+esc(r.model||'未知模型')+'</span><small>'+qty+'</small>'+(img?'':cacheDetail(r))+'</li>';
}
let shownEntries=[],entryCursor=0;
function moreEntries(){
  const portion=shownEntries.slice(entryCursor,entryCursor+25);
  $('#billList').insertAdjacentHTML('beforeend',portion.map(detailRow).join(''));
  entryCursor+=portion.length;
  $('#billMore').hidden=entryCursor>=shownEntries.length;
}
async function orangeAccount(btn){
  const output=$('#accountFigures');
  if(!output)return;
  output.textContent='正在查询…';
  try{
    const result=await call('orangeUsage');
    if(!output.isConnected)return;
    const label=result.limited?'额度剩余':'余额';
    output.innerHTML='今日实扣 <b>'+money(result.today,result.currency)+'</b>　'+label+' <b>'+money(result.balance,result.currency)+'</b>';
  }catch(e){output.textContent=e.message||'查询失败，请稍后重试';}
}
async function openLedger(scope='here',refresh=false){
  const serial=++ledgerView, all=scope==='all', t=current;
  ledgerScope=scope;
  const scroll=refresh?sheet.scrollTop:0;
  if(!refresh)open('ledger','白璃的小账本','<p>正在读取用量…</p>');
  const rows=all?await threadSummaries(true):[{id:t.id,title:t.title,ledger:t.ledger||[]}];
  if(serial!==ledgerView||modal!=='ledger'||t!==current)return;
  const items=rows.flatMap(row=>row.ledger.map(r=>({...r,title:row.title}))).sort((a,b)=>a.time-b.time);
  ledgerModels=[...new Set([pref.model,pref.drawing.model,...items.map(r=>r.model),...Object.keys(feeSettings().prices)].filter(Boolean))];
  const tab=(name,label)=>'<button data-act="ledger" data-scope="'+name+'" aria-pressed="'+(scope===name)+'">'+label+'</button>';
  const tabs=isChat()?'<div class="billTabs">'+tab('here','当前对话')+tab('all','全部对话')+'</div>':'';
  const supported=info.hasKey&&(info.base||baseURL).replace(/\/+$/,'')===baseURL;
  const account=!supported?'':'<div class="billAccount"><div><b>橘子账户</b><small id="accountFigures" role="status">含其他设备用量，单独核对</small></div>'+
    '<button data-act="orangeUsage" title="查询账户余额和今日实扣">'+icon('refresh-cw')+'查询</button></div>';
  const none=all?'暂无用量记录':t.messages.length?'此对话还没有可用的记录':'还没有发出请求';
  const details='<div class="billHeading">请求明细 <small>'+items.length+' 笔</small></div>'+
    '<ul id="billList"></ul><button data-act="ledgerMore" id="billMore">查看更多'+icon('chevron-down')+'</button>';
  const empty='<div class="billEmpty">'+icon('notebook')+'<b>'+none+'</b><small>从本版起记录，旧消息不补算。</small></div>';
  const rate=feeSettings().multiplier;
  const main=tabs+(items.length?summaryHTML(items,all):empty)+
    row('ledgerRates','settings-2','计费与上下文',rate+'×')+account+(items.length?details:'');
  open('ledger','白璃的小账本',main);
  shownEntries=items.reverse();entryCursor=0;
  if(items.length)moreEntries();
  sheet.scrollTop=scroll;
}
function openRates(){
  const settings=feeSettings();
  const field=(id,label,value,placeholder='未设置')=>'<label>'+label+'<input id="'+id+'" inputmode="decimal" type="number" min="0" step="any" placeholder="'+esc(placeholder)+'" value="'+esc(value??'')+'"></label>';
  const options=ledgerModels.map((m,i)=>'<option value="'+i+'">'+esc(m)+'</option>').join('');
  open('rates','计费与上下文','<label>模型<select id="rateModel">'+options+'</select></label>'+
    '<div id="rateFields"></div>'+field('multiplier','全局估算倍率',settings.multiplier)+
    '<p>估算会按新费率重新计算，实报金额不变。价格单位为美元。</p>'+
    cta('saveRates','check','保存')+'<button class="rateBack" data-act="ledgerBack">'+icon('arrow-left')+'返回账本</button>');
  const render=()=>{
    const model=ledgerModels[$('#rateModel').value],own=settings.prices[model]||{};
    const base=BailiPricing.rate(model);
    const price=(id,label)=>field(id,label,own[id],base?.[id]??'未设置');
    $('#rateFields').innerHTML='<div class="rateUnit">聊天 · 每百万 token</div><div class="rateTokens">'+
      price('input','普通输入')+price('cached','缓存输入')+price('output','输出')+'</div>'+
      '<small>'+(base?'留空采用内置参考价 · '+BailiPricing.priceDate:'无内置参考价，留空仅统计用量和实报费用')+'</small>'+
      '<div class="ratePair">'+price('perImage','生图 · 每张')+field('limit','上下文上限',settings.limits?.[model],'token 数')+'</div>';
  };
  $('#rateModel').onchange=render;render();
}
function saveRates(){
  const settings=feeSettings(),model=ledgerModels[$('#rateModel').value];
  const get=id=>{
    const node=$('#'+id);
    if(!node.validity.valid||node.valueAsNumber>1e12)throw Error('请填写有效的非负数');
    return node.value===''?null:node.valueAsNumber;
  };
  const own={};
  for(const field of ['input','cached','output','perImage']){
    const value=get(field);
    if(value!=null)own[field]=value;
  }
  const fields=['input','cached','output'].filter(k=>k in own);
  if(fields.length&&fields.length!==3)return toast('请填齐三项聊天单价，或将三项都留空');
  const limit=get('limit'),multiplier=get('multiplier');
  if(limit!=null&&(!validCount(limit)||limit===0))return toast('上下文上限请填写正整数');
  if(multiplier==null||multiplier<=0)return toast('倍率需大于零');
  const prices={...settings.prices,[model]:own},limits={...settings.limits,[model]:limit};
  if(!Object.keys(own).length)delete prices[model];
  if(!limit)delete limits[model];
  pref.ledgerRates={prices,limits,multiplier};remember();ledgerBar(current);
  return openLedger(ledgerScope);
}
