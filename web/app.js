'use strict';
const $=s=>document.querySelector(s);
const feed=$('#feed'), draft=$('#draft'), veil=$('#veil'), sheet=$('#sheet');
let info={hasKey:false,pc:null}, current, modal='', noticeTimer, sending=false;
const active=new Map(), cache=new Map(), drafts=new Map();
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const md=window.markdownit({html:false,breaks:true,linkify:true}).disable('image');
// Match the whole address so webUrl rejects credentials instead of linking a partial host.
md.linkify.set({fuzzyLink:false,fuzzyEmail:false,urlAuth:true});
function webUrl(value){
  if(!/^https?:\/\/[^/\\\s]/i.test(value)||value.length>8192)return '';
  try{
    const url=new URL(value);
    return url.username||url.password||url.port==='0'||url.href.length>8192?'':url.href;
  }catch{return '';}
}
md.validateLink=value=>!!webUrl(value);
// Keep navigation in the Android bridge, even for long presses and modified clicks.
function webLink(url){
  return `<a role="link" tabindex="0" data-act="webLink" data-url="${esc(url)}" title="${esc(url)}">`;
}
md.renderer.rules.link_open=(tokens,i)=>webLink(webUrl(tokens[i].attrGet('href')));
function bubbleText(value){
  const text=value||'';
  let html='',pos=0;
  for(const match of md.linkify.match(text)||[]){
    const url=webUrl(match.url);
    if(!url)continue;
    html+=esc(text.slice(pos,match.index))+webLink(url)+esc(match.raw)+'</a>';
    pos=match.lastIndex;
  }
  return html+esc(text.slice(pos));
}
const blockCopy=label=>tool('copyBlock','copy',label);
md.renderer.rules.blockquote_open=()=>`<div class="quoteBlock">${blockCopy('复制引用')}<blockquote>\n`;
md.renderer.rules.blockquote_close=()=>'</blockquote></div>\n';
for(const type of ['fence','code_block']){
  const render=md.renderer.rules[type];
  md.renderer.rules[type]=(...args)=>`<div class="codeBlock">${blockCopy('复制代码')}${render(...args)}</div>\n`;
}
function icon(k){
  const shapes=iconNodes[k]||[];
  return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">'+shapes.map(([tag,attr])=>'<'+tag+' '+Object.entries(attr).map(([k,v])=>k+'="'+esc(v)+'"').join(' ')+'/>').join('')+'</svg>';
}
document.querySelectorAll('[data-icon]').forEach(el=>{
  el.innerHTML=icon(el.dataset.icon);
  if(el.title)el.setAttribute('aria-label',el.title);
});
const tool=(action,symbol,title,data='')=>`<button class="tool" data-act="${action}" title="${title}" aria-label="${title}" ${data}>${icon(symbol)}</button>`;
const row=(action,symbol,label,value='')=>`<button class="row" data-act="${action}">${icon(symbol)}<b>${label}</b><small>${esc(value)}</small>${icon('chevron-right')}</button>`;
const cta=(action,symbol,label)=>`<button class="primary" data-act="${action}">${icon(symbol)}${label}</button>`;
function toast(text){
  clearTimeout(noticeTimer); $('#notice').textContent=text; $('#notice').hidden=false;
  noticeTimer=setTimeout(()=>$('#notice').hidden=true,3200);
}
function warn(e){ if(e.message!=='已取消')toast(e.message||String(e)); }
function copySheet(text,reason=''){
  const size=text.length>1000?1000:200;
  open('manualCopy','分段复制',`
    <p id="copyStatus" role="status" ${reason?'':'hidden'}>${esc(reason)}</p>
    <div class="partSize"><span id="partCount"></span><select aria-label="每段长度" id="partLimit">
      ${[200,1000,4000].map(n=>'<option value="'+n+'" '+(n===size?'selected':'')+'>每段最多 '+n+' 字</option>').join('')}
    </select></div>
    <textarea readonly rows="7" aria-label="待复制的文字"></textarea>
    <div class="partNav">${tool('prevPart','chevron-left','上一段')}
      <button data-act="copyPart" class="primary">${icon('copy')}复制本段</button>
      ${tool('nextPart','chevron-right','下一段')}</div>
    ${row('saveText','download','保存全文为 TXT')}`);
  const area=$('#sheet textarea'),limit=$('#partLimit'),status=$('#copyStatus');
  const copy=$('#sheet [data-act=copyPart]'),saved=$('#sheet [data-act=saveText] small');
  let splits,index=0;
  const show=()=>{
    copy.innerHTML=icon('copy')+'复制本段';
    area.value=text.slice(splits[index],splits[index+1]);
    area.scrollTop=0;
    $('#partCount').textContent='第 '+(index+1)+' / '+(splits.length-1)+' 段';
    $('[data-act=prevPart]').disabled=index===0;
    $('[data-act=nextPart]').disabled=index===splits.length-2;
  };
  const divide=()=>{
    splits=[0];
    const n=Number(limit.value);
    for(let pos=0;pos<text.length;){
      let end=textEnd(text,pos,n);
      if(end<text.length){
        const line=pos+text.slice(pos,end).lastIndexOf('\n')+1;
        if(line>pos+n/2)end=line;
      }
      splits.push(end);
      pos=end;
    }
    index=0;show();
  };
  limit.onchange=divide;
  const bind=(name,fn)=>{
    const btn=$('#sheet [data-act='+name+']');
    btn.onclick=async e=>{
      e.stopPropagation();
      if(btn.dataset.wait)return;
      btn.dataset.wait='1';
      try{await fn();}
      catch(error){
        if(error.message!=='已取消'){
          status.textContent=error.message;status.hidden=false;
          if(name==='copyPart'){area.focus();area.select();}
        }
      }finally{delete btn.dataset.wait;}
    };
  };
  bind('prevPart',()=>{index--;show();});
  bind('nextPart',()=>{index++;show();});
  bind('copyPart',async()=>{
    const page=index;
    await call('copy',{text:text.slice(splits[page],splits[page+1])});
    status.hidden=true;
    if(index===page)copy.innerHTML=icon('check')+'已复制本段';
  });
  bind('saveText',async()=>{await call('saveText',{text});saved.textContent='已保存';});
  divide();
}
async function copyMessage(text){
  if(!text)return toast('没有可复制的内容');
  try{
    if(text.length>480*1024)throw Error('内容过长，请分段复制。');
    await call('copy',{text});
    toast('已复制');
  }catch(e){
    const reason=(e.message||'剪贴板暂时不可用。').slice(0,100);
    if(!veil.hidden)return toast(reason);
    clearTimeout(noticeTimer);
    $('#notice').hidden=true;
    copySheet(text,reason);
  }
}
document.addEventListener('copy',e=>{
  if(!e.cancelable||e.defaultPrevented||!veil.hidden||e.target.closest?.('input,textarea,[contenteditable]'))return;
  const selection=window.getSelection();
  if(!selection||selection.rangeCount!==1||selection.isCollapsed)return;
  const node=selection.getRangeAt(0).commonAncestorContainer;
  const body=(node.nodeType===Node.ELEMENT_NODE?node:node.parentElement)?.closest('.prose,.bubble');
  if(!body||!feed.contains(body))return;
  const text=selection.toString();
  if(!text)return;
  e.preventDefault();
  copyMessage(text);
});
const isChat=()=>current.mode==='chat';
function blank(mode,roleId){
  const t={id:Date.now().toString(36)+Math.random().toString(36).slice(2,8),mode,messages:[],updated:Date.now(),title:''};
  if(mode==='chat'){
    const p=profileById(roleId||pref.defaultPersona);
    t.personaId=p.id;
    t.shared=p.shareNew;
  }
  return t;
}
function persist(t){
  t.updated=Date.now();
  return dbOp('put',t).catch(warn);
}
const last=t=>t.messages[t.messages.length-1];
function photo(d,cls='photo'){
  return d&&/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/.test(d)?`<img class="${cls}" src="${d}" alt="图片" data-act="zoom">`:'';
}
function greeting(){
  const chat=isChat(),ready=chat?info.hasKey:info.pc;
  const h=new Date().getHours();
  const hello=h<5?'还没睡呀':h<11?'早上好呀':h<14?'中午好呀':h<18?'下午好呀':'晚上好呀';
  return `<div class="welcome"><div class="mascot">
    <span class="shine a">✦</span><span class="shine b">✧</span><span class="shine c">✦</span>
    <img src="${chat?'baili':'study'}.webp" alt="白璃"></div>
    <h1>${chat?hello+'，我在呢':'白璃工作台'}</h1>
    <p>${chat?'今天想和'+esc(profileFor(current).name)+'聊点什么？':ready?esc(info.pc.name):'把电脑连上，一起做点什么吧。'}</p>
    ${!ready?cta(chat?'api':'pair',chat?'key-round':'qr-code',chat?'设置聊天 API':'配对电脑'):chat?'':row('pair','monitor-check','已配对','管理电脑')}
    </div>`;
}
function msgHTML(m,i,t){
  const own=m.role==='user', busy=m.state==='running', err=m.error;
  let body=own?`<div class="bubble">${bubbleText(m.text)}</div>`:`<div class="prose">${md.render(m.text)}</div>`;
  if(m.progress&&m.progress.length)body=`<details class="progress" ${busy?'open':''}><summary>${busy?'正在处理':'任务进度'} · ${m.progress.length}</summary><ol>${m.progress.slice(-8).map(x=>'<li>'+esc(x)+'</li>').join('')}</ol></details>`+body;
  const files=(m.files||[]).map((f,j)=>`<button class="file" data-act="download" data-i="${i}" data-j="${j}">${icon('file-text')}<span>${esc(f.name)}<small>${Math.max(1,Math.round(f.size/1024))} KB</small></span>${icon('download')}</button>`).join('');
  const canRetry=!own&&!m.drawing&&i===t.messages.length-1&&!busy&&m.state!=='done';
  const hasPrompt=t.mode==='chat'&&!own&&m.state==='done'&&!m.drawing
    &&/(?:画图|绘画|生图|插画|画风|提示词|绘图|图像生成|立绘|构图)/.test(m.text)
    &&/<(?:blockquote|pre)>/.test(body);
  if(!own&&m.drawing)body=drawingHTML(m,i);
  return `<article class="${own?'mine':'theirs'}" data-index="${i}">
    ${own?'':`<div class="by"><img src="${profilePic(t)}" alt="">${esc(m.speaker||profileFor(t).name)} <time>${new Date(m.time).toTimeString().slice(0,5)}</time></div>`}
    ${m.reviewId?'<small class="reviewStatus">'+icon('eye')+'成图回看</small>':m.reviewTextOnly?'<small class="reviewStatus">已改为仅发文字</small>':''}
    ${m.galleryId?'<small class="reviewStatus">'+icon('eye')+'人设图库 · '+esc(m.galleryLabel)+'</small>':''}
    ${m.omittedAttachments?'<small class="reviewStatus">备份未包含 '+esc(m.omittedAttachments)+' 个附件</small>':''}
    ${messageAttachments(m,i)}${body}${files}${searchResult(m,i)}${editSuggestionHTML(t,m,i)}
    ${t.mode==='chat'&&!busy&&!err?stickerHTML(m.sticker):''}
    ${busy&&!m.text?`<div class="pulse">${icon('loader-circle')}${m.drawing?.editId?'正在修改原图':m.drawing?'正在画图':m.search?'正在联网查证':m.job?'电脑正在处理':'正在思考'}…</div>`:''}
    ${err?`<p class="error">${esc(err)}</p>`:''}
    ${!own&&!busy?memoryOfferHTML(t,m,i):''}
    ${!busy&&!m.localSticker&&(!own||m.text?.length>200)?`<div class="msg-tools">${m.text?tool('copy','copy','复制整条消息',`data-i="${i}"`):''}
      ${m.text?.length>200?`<button data-act="copyParts" data-i="${i}">${icon('file-text')}分段复制</button>`:''}
      ${hasPrompt?`<button class="quoteArt" data-act="quoteArt">${icon('image-plus')}用这段画图</button>`:''}
      ${canRetry?reviewActions(m,t):''}
      ${canRetry&&(m.autoLookup||m.search)?'<button data-act="retryOffline">不联网重试</button>':''}</div>`:''}
  </article>`;
}
function paint(t=current,full=false,force=false){
  if(t!==current)return;
  const down=force||feed.scrollHeight-feed.scrollTop-feed.clientHeight<95;
  const n=t.messages.length;
  feed.classList.toggle('empty',!n);
  if(!n)feed.innerHTML=greeting();
  else if(full||!feed.querySelector('article'))feed.innerHTML=t.messages.map((m,i)=>msgHTML(m,i,t)).join('');
  else{
    while(feed.children.length>n-1)feed.lastElementChild.remove();
    for(let i=feed.children.length;i<n;i++)feed.insertAdjacentHTML('beforeend',msgHTML(t.messages[i],i,t));
  }
  $('#quick').hidden=!!n;
  if(down)feed.scrollTop=feed.scrollHeight;
  updateControls();
}
function updateControls(){
  const busy=active.has(current.id), go=$('#send');
  const text=draft.value.trim(),search=wantsSearch(current,text);
  const edit=!busy&&!search&&quickEdit(current,text);
  const draw=!busy&&!search&&!edit&&chatDrawing(current,text);
  renderEditDraft(edit);
  renderSearchChoice(current,text,busy,search,draw||edit);
  if(edit)$('#reviewDraft').hidden=true;
  else renderReviewDraft(search,draw);
  renderGalleryDraft(search,draw);
  $('#artIntent').hidden=!draw;
  if(draw){
    const ref=forPortrait(profileFor(current),typeof draw==='string'?draw:draft.value);
    $('#artIntentLabel').textContent='生成一张 · '+(ref?'参考 '+ref.label:artStyles[pref.artStyle.preset][0]);
  }
  go.innerHTML=icon(busy?'square':edit?'pen-line':draw?'image-plus':'arrow-up');
  go.title=busy?'停止':edit?'修改上一张':draw?'生成一张':'发送'; go.setAttribute('aria-label',go.title);
  go.disabled=!busy&&(loadingAttachment.has(current)||(!draft.value.trim()&&!hasAttachments(current)&&!stickerDrafts.has(current)));
  $('#draw').hidden=!isChat()||hasAttachments(current)||stickerDrafts.has(current)||loadingAttachment.has(current);
}
function controls(){
  showContext();
  ledgerBar(current);
  $('#newLabel').textContent=isChat()?'新建对话':'新建任务';
  $('#draw').hidden=!isChat();
  for(const mode of ['chat','work'])$('nav [data-act='+mode+']').setAttribute('aria-pressed',current.mode===mode);
  const label=isChat()?pref.model:info.pc?info.pc.name:'连接电脑';
  $('#model').innerHTML=icon(isChat()?'sparkles':'monitor')+'<span>'+esc(label)+'</span>'+icon('chevron-down');
  draft.placeholder=isChat()?'和'+profileFor(current).name+'说说话…':'让白璃在电脑上做点什么…';
  draft.maxLength=isChat()?24000:10000;
  $('#quick').innerHTML=isChat()?`<button data-act="memory">${icon('book-heart')}记忆本</button><button data-act="history">${icon('clock-3')}聊天记录</button>`:`<button data-act="pair">${icon('monitor-smartphone')}我的电脑</button><button data-act="history">${icon('clock-3')}任务记录</button>`;
  syncDraft();
}
function syncDraft(){
  draft.style.height='auto'; draft.style.height=draft.scrollHeight+'px';
  renderAttachments();
  renderStickerDraft();
  updateControls();
}

async function switchTo(mode,id,reset=false,roleId){
  resetReview();
  resetGallery();
  if(current) drafts.set(current.id,draft.value);
  const target=id||pref[mode];
  let t=reset?null:cache.get(target);
  if(!t&&target&&!reset)t=await dbOp('get',target);
  const thread=t||blank(mode,roleId||(!reset&&mode==='chat'&&pref.lastPersona));
  if(thread.mode==='chat'){
    if(!thread.personaId)thread.personaId='baili';
    pref.lastPersona=thread.personaId;
  }
  current=thread; cache.set(current.id,current);
  pref.mode=mode;pref[mode]=current.id; remember();
  draft.value=drafts.get(current.id)||'';
  closeSheet(); controls();
  const end=last(current);
  if(end&&end.state==='running'&&!active.has(current.id)){
    if((current.mode==='work'&&end.job&&info.pc)||(current.mode==='chat'&&end.task))run(current,end,true);
    else {end.state='error'; end.error='上次回复中断了。'; persist(current);}
  }
  paint(current,true,true);
}
const delay=ms=>new Promise(ok=>setTimeout(ok,ms));
async function poll(t,m,op){
  let attempts=0;
  while(!op.stopped){
    let job;
    try{job=await computer('/jobs/'+m.job);}
    catch(error){
      if(++attempts>=3)throw error;
      m.error='连接中断，正在重新连接…';paint(t);await delay(2200*attempts);continue;
    }
    if(op.stopped)return;
    attempts=0;m.error='';
    m.progress=job.progress||[];m.text=job.text||'';
    m.files=job.files||[];
    if(job.status!=='running'){
      m.state=job.status==='done'?'done':'error';
      m.error=job.error||(job.status==='cancelled'?'任务已停止。':'');
      return;
    }
    paint(t);
    await delay(1800);
  }
}
function acknowledge(task){
  if(task)call('ackTask',{key:task.key}).catch(()=>{});
}
function checkLookup(t,m,op){
  const ctx=op.gallery;
  if(!ctx||op.stopped||!info.hasKey||current!==t||last(t)!==m||ctx.epoch!==galleryEpoch||
     ctx.persona!==profileFor(t)||ctx.base!==info.base||ctx.model!==pref.model||ctx.endpoint!==pref.endpoint||
     m.autoLookup&&(pref.autoSearch===false||lookupRoute()!==m.autoLookup))
    throw Error('对话、服务或联网设置已变更，已停止后续请求。请重新提问。');
}
async function phase(t,m,op,method,params,delta,trace){
  const old=m.task;
  if(old?.method===method&&(method!=='chat'||params==null)){
    const watch=call('watchTask',{key:old.key},delta);
    op.id=watch.id;
    return watch;
  }
  const key=t.id+'_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,10);
  m.task={key,method,model:params.body?.model||params.model,time:Date.now(),trace};
  if(method==='chat'&&!m.reviewId&&!m.galleryId&&pref.memorySuggestions!==false)m.task.scope=memoryScope(t);
  // Commit the new stage before starting a billable request. A restore only reattaches.
  t.updated=Date.now();
  await dbOp('put',t);
  acknowledge(old);
  if(op.stopped)throw Error('已取消');
  if(method==='generate'&&m.drawing?.editId){
    const source=checkEdit(t,op.edit,true);
    if(source.messageId!==m.drawing.editId||last(t)!==m||params.refId)
      throw Error('修改底图已变更，请重新选择。');
    params={...params,editFile:source.file,expectedBase:op.edit.base};
  }
  if(m.lookupQuery||method==='chat'&&m.autoLookup&&!m.galleryId)checkLookup(t,m,op);
  if(m.reviewId)checkReview(t,op.review);
  if(m.galleryId)chatGalleryItem(t,op.gallery,m.galleryId);
  else if(op.catalog?.length||m.drawing?.refId)checkGallery(t,op.gallery);
  if(m.drawing?.refId&&op.gallery.imageBase!==info.imageBase)throw Error('生图服务已更改，请重新选择。');
  const request=call(method,params,delta,key);
  op.id=request.id;
  return request;
}
// A tool decision and its answer can be separate billable chat requests.
// Only a restored task is watched; never submit its input a second time.
async function chatPhase(t,m,op,watch){
  const trace={},filterDelta=memoryDelta();
  let params=null;
  if(!watch){
    const preview=m.galleryId?await prepareGallery(t,m,op):m.reviewId?await prepareReview(t,op):null;
    if(op.stopped)throw Error('已取消');
    params=chatBody(t,trace,preview,op.catalog,op.searchTopic);
    if(m.reviewId)params.expectedBase=op.review.base;
    else if(m.galleryId||op.catalog.length||m.autoLookup||m.lookupQuery)params.expectedBase=op.gallery.base;
  }
  const result=await phase(t,m,op,'chat',params,chunk=>{
    if(op.stopped||m.requestPicture)return;
    m.text+=filterDelta(chunk);
    if(!op.frame)op.frame=setTimeout(()=>{op.frame=null;if(active.get(t.id)===op)paint(t);},75);
  },trace);
  recordUse(t,m.task,result.usage);
  return result;
}
async function run(t,m,resume=false,review=null,pick=null,edit=null){
  if(active.has(t.id))return;
  const op={review,edit,gallery:pick?.ctx||(!resume&&t.mode==='chat'?galleryContext(t):null)};
  active.set(t.id,op);
  const generation=!resume&&pref.artReview==='auto'?reviewGeneration:null;
  if(t.mode==='chat')m.speaker=profileFor(t).name;
  m.state='running';m.error='';paint(t,false,true);
  try{
    if(!m.drawing&&t.mode==='chat'){
      const cfg=pref.drawing,style=styleText();
      if(m.lookupQuery&&m.task?.method!=='chat'){
        const found=await phase(t,m,op,'webLookup',{query:m.lookupQuery});
        if(op.stopped)return;
        acceptSearch(m,found);
        if(!m.sources.length)throw Error('必应没有返回可用来源，请换个搜索词再试。');
        checkLookup(t,m,op);
        paint(t);
      }
      const entries=m.reviewId||m.galleryId||m.task?.method==='chat'?[]:memoryEntries(t).map(x=>({...x}));
      op.catalog=m.noTools?[]:galleryCatalog(t,m,op.gallery);
      if(!resume&&m.allowDrawing&&!m.requestPicture&&editHost()&&!excludesEdit(t.messages[t.messages.length-2].text)){
        const source=latestArt(t);
        if(source){
          op.edit=editContext(t,source,true);
          m.allowEditing=true;
        }
      }
      let result=await chatPhase(t,m,op,m.task?.method==='chat');
      if(op.stopped)return;
      const evidence=result.searched===true||result.sources?.length;
      if(evidence&&(result.viewRefId||result.drawPrompt||result.editPrompt!=null||result.searchQuery!=null))
        throw Error('本次检索还返回了其他工具请求，已停止后续操作。');
      if(result.editPrompt!=null)return showEditSuggestion(t,m,op,result);
      if(result.searchQuery!=null){
        const query=typeof result.searchQuery==='string'?result.searchQuery.trim():'';
        if(resume||m.search||m.lookupQuery||m.galleryId||m.reviewId||m.requestPicture||
           !['function','bing'].includes(m.autoLookup)||result.drawPrompt||result.viewRefId||!query||query.length>500)
          throw Error('本次搜索请求无效或已过期，未继续联网。');
        checkLookup(t,m,op);
        m.allowDrawing=false;m.text='';op.catalog=[];
        if(m.autoLookup==='bing'){
          m.pendingBing=query;
          m.text='我想再查一下资料。请先确认要发给必应的搜索词。';
          m.state='done';
          return;
        }
        m.search=true;op.searchTopic=query;
        paint(t);
        result=await chatPhase(t,m,op,false);
        if(op.stopped)return;
        if(result.searchQuery!=null||result.editPrompt!=null||result.viewRefId||result.drawPrompt)
          throw Error('检索后没有收到完整的文字回复，已停止后续调用。');
      }else if(result.viewRefId){
        if(resume||m.requestPicture||m.galleryId||!op.catalog.some(x=>x.id===result.viewRefId))
          throw Error('未获准查看这张人设图，请在图库中重新选择。');
        const item=chatGalleryItem(t,op.gallery,result.viewRefId);
        delete m.autoLookup;
        m.galleryId=item.id;m.galleryLabel=item.label;
        m.allowDrawing=false;m.text='';
        op.catalog=[];
        paint(t);
        result=await chatPhase(t,m,op,false);
        if(op.stopped)return;
        if(result.viewRefId||result.drawPrompt||result.editPrompt!=null||result.searchQuery!=null)throw Error('本次查看已结束，没有收到看图回复。');
      }
      if(!m.lookupQuery&&!m.galleryId&&(m.search||m.autoLookup==='native'))acceptSearch(m,result);
      const parsed=readMemoryReply(result.text||'');
      if(!m.allowDrawing||!result.drawPrompt){
        m.text=parsed.text;
        if(!m.text.trim())throw Error('本次没有收到回复正文，请重试。');
        m.state='done';
        if(!m.reviewId&&!m.galleryId)memoryCandidate(t,m,m.task.scope,entries,parsed.suggestion);
        reactToReply(t,m);
        return;
      }
      if(pref.drawing!==cfg||pref.chatDraw===false||!canDraw())throw Error('生图设置已变更，请检查后重试。');
      checkGallery(t,op.gallery);
      m.drawing=drawingRequest(t,result.drawPrompt,cfg,style,cfg,'auto',t.messages[t.messages.length-2].text,result.drawRefId);
      if(!imageOnly(t.messages[t.messages.length-2].text))
        m.pendingCaption=(result.drawCaption||'').trim()||parsed.text.trim();
      m.text='';
      t.messages[t.messages.length-2].drawing=true;
      paint(t);
    }
    if(m.drawing){
      const params=m.task?.method==='generate'?null:await drawingPayload(t,m.drawing);
      if(op.stopped)return;
      const result=await phase(t,m,op,'generate',params);
      recordUse(t,m.task,result.usage);
      if(!isDrawingFile(result.file))throw Error('未收到可用的图片。');
      if(op.stopped)await call('deleteGenerated',{file:result.file});
      else {
        m.file=result.file;m.text=m.pendingCaption||'';m.state='done';
        offerReview(t,m,generation);
      }
    }else{
      if(!resume){
        const result=await computer('/jobs','POST',workBody(t));
        m.job=result.id; m.pc=info.pc.url;
        await persist(t);
      }
      if(op.stopRequested)await stop(t);
      if(!op.stopped)await poll(t,m,op);
    }
  }catch(e){
    if(!op.stopped){
      m.error=e.message;
      if(m.lookupQuery&&m.sources?.length)m.error='已获取网页来源，但整理回答失败。'+m.error;
      else if((m.search||m.autoLookup)&&!m.lookupQuery&&/400|404|422|不支持|接口格式/.test(m.error))
        m.error+=' 接口可能不支持联网工具。可点「不联网重试」，或在「底层设定」关闭按需联网。';
      m.state=m.job?'offline':'error';
    }
  }finally{
    if(op.stopped&&!m.error){m.state='error';m.error='已停止。';}
    const completed=m.task;
    delete m.task;delete m.pendingCaption;delete m.allowEditing;
    try{
      t.updated=Date.now();await dbOp('put',t);
      acknowledge(completed);
    }catch(e){warn(e);}
    if(active.get(t.id)===op)active.delete(t.id);
    if(t.mode==='chat')refreshLedger(t);
    paint(t);
  }
}
async function stop(t){
  const op=active.get(t.id),m=last(t);
  if(!op||op.stopped)return;
  if(t.mode==='chat'){
    op.stopped=true;
    if(m.task||op.id)await call('cancel',{id:op.id,key:m.task?.key});
  }else{
    if(!m.job){op.stopRequested=true;toast('收到任务编号后会停止');return;}
    const job=await computer('/jobs/'+m.job,'DELETE');
    if(job.status==='done')return;
    op.stopped=true;
    m.state='error';m.error='任务已停止。';
    await persist(t);paint(t);
  }
}
async function send(retry=false,query='',offline=false){
  const t=current,prev=last(t),text=draft.value.trim()||query;
  if(active.has(t.id))return stop(t);
  if(sending||loadingAttachment.has(t)||(!retry&&!text&&!hasAttachments(t)&&!stickerDrafts.has(t)))return;
  const search=!offline&&(!!query||(retry?!!prev?.search&&!prev.autoLookup:wantsSearch(t,text)));
  if(!retry&&!search){
    const sticker=requestedSticker(t,text);
    if(validSticker(sticker))return localSticker(t,text,sticker);
  }
  if(search&&!retry&&!query&&pref.lookupMode==='bing')return bingSheet();
  if(!retry&&!search&&quickEdit(t,text))return submitArtEdit($('#editDraft').edit,text,true);
  if(!retry&&!search&&prev?.state==='error'&&prev.drawing?.editId&&retryEditIntent(t,text)){
    const source=t.messages.find(x=>x.messageId===prev.drawing.editId);
    return openEdit(editContext(t,source,false),prev.drawing.description,true);
  }
  const intent=!retry&&!search&&chatDrawing(t,text);
  if(intent){
    if(!canDraw())return artConfig();
    if(!info.hasKey||imageOnly(text)||typeof intent==='string'){
      searchOverride.delete(t);
      return submitDrawing(typeof intent==='string'?intent:text,pref.drawing,styleText(),true);
    }
  }
  if(isChat()&&!info.hasKey)return openAPI();
  if(!isChat()&&!info.pc)return pairSheet();
  if(!isChat()&&prev&&prev.state==='offline'){
    if(!retry){toast('请先恢复任务进度，或新建任务');return;}
    return run(t,prev,true);
  }
  const m={role:'assistant',time:Date.now(),text:'',state:'running',search};
  if(offline)m.noTools=true;
  if(!search&&!offline&&!(retry&&(prev?.galleryId||prev?.reviewTextOnly))){
    const auto=retry?prev?.autoLookup:autoSearchMode(t,text,intent);
    if(auto&&pref.autoSearch!==false)m.autoLookup=lookupRoute();
  }
  const review=retry?null:reviewForTurn(t,text,search,intent);
  const pick=retry?null:galleryForTurn(t,text,search,intent);
  if(pick){
    m.galleryId=pick.item.id;m.galleryLabel=pick.item.label;
    galleryDraft=null;
  }
  if(review){
    m.reviewId=review.messageId;
    reviewDraft=null;
  }
  if(!offline&&(query||retry&&prev?.lookupQuery))m.lookupQuery=query||prev.lookupQuery;
  if(retry){
    if(!prev||prev.role!=='assistant'||prev.state==='done'&&!query)return;
    if(!query&&(prev.reviewId||prev.reviewTextOnly||prev.galleryId))m.reviewTextOnly=true;
    if(prev.state==='done'&&!prev.pendingBing)t.messages.push({role:'user',text:'用必应核实：'+query,time:Date.now()});
    else t.messages.pop();
  }else{
    const attachments=attachmentDraft(t);
    const sticker=stickerDrafts.get(t);
    t.messages.push({role:'user',time:Date.now(),text,attachments,sticker,textOnly:textOnly.has(t)});
    if(!t.title)t.title=text.slice(0,40)||attachments[0]?.name||(validSticker(sticker)?'表情 · '+stickerNames[sticker]:'图片');
    stickerDrafts.delete(t);
    unsent.delete(t);textOnly.delete(t);searchOverride.delete(t);draft.value='';syncDraft();
  }
  m.allowDrawing=!offline&&!review&&!pick&&!m.reviewTextOnly&&!search&&allowArtTool(t,last(t));
  m.requestPicture=m.allowDrawing&&(retry?!!prev?.requestPicture:!!intent);
  t.messages.push(m);
  if(t.mode==='work'){
    sending=true;
    try{await persist(t);}
    finally{sending=false;}
  }
  paint(t,true,true);
  return run(t,m,false,review,pick);
}
function closeSheet(){
  if(modal==='backup'){
    if(backupBusy())return;
    backupLeave();
  }
  if(modal==='zoom')detachArtZoom();
  modal='';veil.hidden=true;sheet.replaceChildren();sheet.className='';sheet.oninput=null;
}
function open(kind,title,content){
  if(modal==='zoom')detachArtZoom();
  modal=kind;
  veil.hidden=false;
  sheet.className=kind;
  sheet.innerHTML=`<div class="heading"><h2>${title}</h2>${tool('close','x','关闭')}</div>${content}`;
  sheet.scrollTop=0;
}
async function history(query='',scroll=0){
  const mode=current.mode;
  const all=(await dbOp('getAll')).filter(t=>t.mode===mode).sort((a,b)=>b.updated-a.updated);
  open('history',mode==='chat'?'聊天记录':'任务记录',`<button class="historyNew" data-act="new">${icon('plus')}${mode==='chat'?'新建对话':'新建任务'}</button>
    <label class="filter">${icon('search')}<input id="query" placeholder="搜索记录" type="search"></label>
    <div class="records"></div>
    <div class="history-bottom">${mode==='chat'?row('memory','book-heart','记忆本'):''}${row('settings','settings','设置')}</div>`);
  const renderList=()=>{
    const q=$('#query').value.trim().toLowerCase();
    $('.records').innerHTML=all.filter(t=>!q||(t.title||'').toLowerCase().includes(q)||(mode==='chat'&&profileFor(t).name.toLowerCase().includes(q))||t.search.toLowerCase().includes(q)).map(t=>
      `<div class="record"><button data-act="select" data-id="${t.id}"><b>${esc(t.title||(mode==='chat'?'新对话':'新任务'))}</b><small>${mode==='chat'?esc(profileFor(t).name)+' · '+(t.shared===false?'仅此对话':'共享')+' · ':''}${esc(new Date(t.updated).toLocaleString('zh-CN'))}${active.has(t.id)?' · 进行中':''}</small></button>
      ${tool('rename','pencil','重命名',`data-id="${t.id}"`)}${tool('delete','trash','删除',`data-id="${t.id}"`)}</div>`
    ).join('')||`<div class="none"><img src="listen.webp" alt=""><p>${q?'没找到相关记录':'还没有记录'}</p></div>`;
  };
  $('#query').value=query;
  $('#query').oninput=renderList;renderList();
  sheet.scrollTop=scroll;
}
function renameSheet(btn){
  const name=isChat()?'对话':'任务',title=btn.closest('.record').querySelector('b').textContent;
  const back=`data-query="${esc($('#query').value)}" data-scroll="${sheet.scrollTop}"`;
  open('rename','重命名'+name,`<label>${name}名称<input id="threadTitle" maxlength="100" enterkeyhint="done" autocomplete="off" value="${esc(title)}"></label>
    <div class="renameActions"><button data-act="history" ${back}>取消</button>
    <button class="primary" data-act="saveRename" data-id="${btn.dataset.id}" ${back}>${icon('check')}保存</button></div>`);
  const input=$('#threadTitle');
  input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Enter')$('#sheet [data-act=saveRename]').click();
    if(e.key==='Escape')$('#sheet [data-act=history]').click();
  };
  input.focus();input.select();
}
async function saveRename(btn){
  const {id,query,scroll}=btn.dataset;
  const input=$('#threadTitle'),title=input.value.trim();
  if(!title){input.focus();return toast('名称不能为空');}
  // Running replies write this same object again when they finish.
  const t=cache.get(id)||await dbOp('get',id);
  if(!t)throw Error('这条记录已不存在');
  const before=t.title;
  t.title=title;
  try{await dbOp('put',t);}
  catch(e){t.title=before;throw e;}
  if(btn.isConnected)return history(query?title:'',Number(scroll));
}
function settings(){
  open('settings','设置',`<div class="profile"><img src="avatar.webp" alt=""><b>白璃</b><small>1.7 预览版 5.5</small></div>
    ${row('ledger','notebook','白璃的小账本','用量与费用')}
    ${row('capabilities','settings-2','底层设定',(pref.autoSearch===false?'手动联网':'按需联网')+' · '+(pref.chatDraw===false?'画图关闭':'自主画图'))}
    ${row('personas','message-circle-heart','聊天人设',isChat()?profileFor(current).name:profileById(pref.defaultPersona).name)}
    ${isChat()?row('gallery','images','人设图库',profileFor(current).name+' · '+galleryItems(profileFor(current)).length+' 张'):''}
    ${isChat()?row('stickers','smile','白璃表情包',stickerModes[stickerMode()]):''}
    ${isChat()?row('memory','book-heart','记忆本',current.shared===false?'仅此对话':'同人设共享'):''}
    ${row('backup','folder-open','数据与备份','导出与恢复')}
    ${row('api','key-round','聊天 API',info.hasKey?'已设置':'未设置')}
    ${row('modelChat','sparkles','模型与推理',pref.model)}
    ${row('artConfig','image-plus','生图设置',pref.drawing.model)}
    ${row('pair','monitor','工作电脑',info.pc?info.pc.name:'未配对')}
    ${row('history','clock-3',isChat()?'聊天记录':'任务记录')}
    ${row('about','book-heart','关于白璃','免责声明')}`);
}

function aboutBaili(){
  open('about','关于白璃',`<div class="profile"><img src="avatar.webp" alt=""><b>白璃</b><small>1.7 预览版 5.5</small></div>
    <h3>免责声明</h3>
    <p>白璃是一款独立开发的「风味 ChatGPT」${isIPhone?'iPhone':'安卓'}客户端，界面与交互设计参考了 ChatGPT。白璃并非 OpenAI 官方产品，与 OpenAI 没有隶属、合作或授权关系。</p>
    <p>没有 ChatGPT 订阅也可以使用白璃。你可以自由选择兼容的 API 服务商，填写自己的接口地址、API Key 和模型名称。</p>
    <p>白璃不提供免费额度。请求会发送给你选择的服务商，实际费用和数据处理规则以该服务商为准。ChatGPT 订阅与 API 计费相互独立。</p>
    ${row('api','key-round','聊天 API')}`);
}

function modelFields(){
  const options=[['','跟随服务商'],['low','Low'],['medium','Medium'],['high','High'],['xhigh','Extra High'],['ultra','Ultra']];
  return `<label>模型名称<input id="name" type="text" spellcheck="false" maxlength="128" value="${esc(pref.model)}"></label>
  <label>推理档位<select id="effort">${options.map(([k,n])=>`<option value="${k}" ${pref.effort===k?'selected':''}>${n}</option>`).join('')}</select></label>`;
}
function openAPI(){
  open('api','聊天 API',`<label>接口地址<input type="url" id="url" value="${esc(info.base||baseURL)}" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
    <label>API 密钥<input id="key" type="password" autocomplete="off" placeholder="${info.hasKey?'已加密保存，留空沿用':'填写这个接口的密钥'}"></label>
    <label>接口类型<select id="endpoint"><option value="responses">Responses</option><option value="chat/completions" ${pref.endpoint!=='responses'?'selected':''}>Chat Completions</option></select></label>
    ${modelFields()}
    <label class="check"><input id="stream" type="checkbox" ${pref.stream?'checked':''}>逐字显示回复</label>
    <label>对话缓存标识<select id="cacheRouting">
      <option value="auto">自动（橘子、OpenAI）</option>
      <option value="on" ${pref.cacheRouting===true?'selected':''}>开启</option>
      <option value="off" ${pref.cacheRouting===false?'selected':''}>关闭</option>
    </select></label>
    ${cta('saveApi','check','保存设置')}
    ${info.hasKey?'<button class="danger" data-act="clear">移除密钥</button>':''}`);
}
async function saveSettings(api){
  const model=$('#name').value.trim(), effort=$('#effort').value;
  if(!model)return toast('请填写模型名称');
  if(api){
    const base=$('#url').value.trim().replace(/\/+$/,'').replace(/\/(?:responses|chat\/completions)$/,'');
    const key=$('#key').value.trim(),endpoint=$('#endpoint').value,stream=$('#stream').checked;
    const cacheRouting={on:true,off:false,auto:null}[$('#cacheRouting').value];
    if(!key&&!info.hasKey)return toast('请填写 API 密钥');
    resetReview();
    resetGallery();
    info=await call('saveApi',{base,key});
    Object.assign(pref,{endpoint,stream,cacheRouting});
  }
  if(model!==pref.model){resetReview();resetGallery();}
  Object.assign(pref,{model,effort});remember();closeSheet();controls();paint();toast('已保存');
}
async function pairSheet(){
  const pc=info.pc;
  if(pc){
    open('pair','工作电脑',`<div class="pcname">${icon('monitor-check')}<b>${esc(pc.name)}</b></div>
     <p>${esc(pc.workspace)}</p><p id="status">正在检查连接…</p>
     ${row('pair','refresh-cw','刷新状态')}<button class="danger" data-act="unpair">解除本机配对</button>`);
    try{
      const s=await computer('/status');
      if($('#status'))$('#status').textContent=s.running?'已连接 · 正在执行任务':'已连接 · 空闲';
    }catch(e){if($('#status'))$('#status').textContent=e.message;}
    return;
  }
  open('pair','配对电脑',`<p>连接到电脑所在的局域网，扫描白璃电脑端的配对码。</p>
    ${cta('scan','scan-line','扫一扫')}
    ${row('scanAlbum','image','从相册识别')}
    <p id="pairError" role="alert" hidden></p>
    <details><summary>粘贴配对信息</summary><textarea id="paircode" rows="3" autocomplete="off" spellcheck="false" placeholder="粘贴电脑端复制的完整配对信息"></textarea>${cta('manual','monitor-smartphone','连接电脑')}</details>`);
}
function confirmSheet(title,text,act,id=''){
  open('confirm',title,`<p>${esc(text)}</p><button class="danger" data-act="${act}" data-id="${esc(id)}">确定</button>`);
}
async function handle(btn){
  const {act,id,i,j}=btn.dataset;
  switch(act){
    case 'chat':case 'work': if(act!==current.mode)return switchTo(act);break;
    case 'history':return history(btn.dataset.query,Number(btn.dataset.scroll)||0);
    case 'select':return switchTo(current.mode,id);
    case 'rename':return renameSheet(btn);
    case 'saveRename':return saveRename(btn);
    case 'new':
      await switchTo(current.mode,null,true);
      draft.focus();
      break;
    case 'delete':
      if(active.has(id))return toast('请先停止正在进行的任务');
      return confirmSheet('删除记录？','这条记录和其中的生成图片、用量明细会从应用中删除。已另存的原图会保留。','removeThread',id);
    case 'removeThread':{
      const old=await dbOp('get',id);
      await dbOp('delete',id);cache.delete(id);drafts.delete(id);drawingDrafts.delete(id);
      for(const message of old?.messages||[]){
        if(isDrawingFile(message.file))await call('deleteGenerated',{file:message.file}).catch(warn);
      }
      if(id===current.id)return switchTo(current.mode,null,true);
      return history();
    }
    case 'draw':return drawSheet();
    case 'quoteArt':{
      const prompt=btn.closest('article').querySelector('.prose blockquote,.prose pre').innerText.trim();
      return drawSheet({...pref.drawing,prompt,style:styleText()});
    }
    case 'textOnly':textOnly.add(current);updateControls();draft.focus();break;
    case 'artConfig':return artConfig(modal==='draw');
    case 'saveArt':return saveArtConfig();
    case 'fixArt':{
      const d=current.messages[i].drawing;
      drawingDrafts.set(current.id,{...pref.drawing.picpi,prompt:d.description||d.prompt,style:d.style??styleText()});
      return artConfig(true,'picpi');
    }
    case 'clearPicpi':return confirmSheet('移除 PicPi 密钥？','移除后，使用 PicPi 需要重新填写密钥。','clearPicpiNow');
    case 'clearPicpiNow':info=await call('saveImageApi',{provider:'picpi',base:picpiBase,clear:true});closeSheet();updateControls();toast('PicPi 密钥已移除');break;
    case 'clearArt':return confirmSheet('移除独立生图密钥？','聊天密钥和已生成的图片会保留。','clearArtNow');
    case 'clearArtNow':info=await call('saveImageApi',{clear:true,base:''});closeSheet();toast('独立生图密钥已移除');break;
    case 'generate':return generateDrawing();
    case 'redraw':{
      const d=current.messages[i].drawing;
      return drawSheet(d.editId?{...d,description:redrawDescription(current,d)}:d);
    }
    case 'editArt':{
      const source=current.messages[i];
      if(source?.messageId!==id)return toast('原消息不可用，请重新选择成图。');
      return openEdit(editContext(current,source,false));
    }
    case 'editSuggestion':{
      const m=current.messages[i],proposal=editSuggestions.get(m);
      if(!proposal||m!==last(current))return toast('建议已过期，请在原图下点「修改这张」。');
      return openEdit(proposal.ctx,proposal.prompt);
    }
    case 'confirmEdit':return submitArtEdit(btn.edit,$('#editPrompt').value.trim(),btn.fromChat);
    case 'retryEdit':{
      const d=current.messages[i].drawing;
      const source=current.messages.find(x=>x.messageId===d.editId);
      return openEdit(editContext(current,source,false),d.description);
    }
    case 'viewArt':return viewDrawing(i);
    case 'reviewArt':{
      const source=current.messages[i];
      if(!reviewable(source)||source.messageId!==id)return toast('原消息不可用，请重新选择成图。');
      return selectReview(current,source,true);
    }
    case 'removeReview':reviewDraft=null;updateControls();break;
    case 'reviewText':return send(true);
    case 'retryReview':return retryReview();
    case 'saveArtFile':await call('saveGenerated',{file:current.messages[i].file});toast('原图已保存');break;
    case 'attach':return attachmentSheet();
    case 'stickers':return stickerSheet();
    case 'stickerMode':return updateStickerMode(id);
    case 'viewSticker':return viewSticker(Number(i));
    case 'chooseSticker':return chooseSticker(Number(i));
    case 'clearSticker':return chooseSticker(null);
    case 'capabilities':return capabilitySettings();
    case 'saveCapabilities':return saveCapabilities();
    case 'bing':return bingSheet(i);
    case 'lookup':{
      const query=$('#bingQuery').value.trim();
      if(!query)return toast('请填写要查的关键词');
      closeSheet();
      return send(btn.dataset.retry==='1',query);
    }
    case 'webSearch':return toggleSearch();
    case 'skipSearch':return skipSearch();
    case 'webLink':{
      const url=webUrl(btn.dataset.url);
      if(!url)return toast('无效的网页链接');
      return call('openSource',{url});
    }
    case 'source':return call('openSource',{url:current.messages[i].sources[j].url});
    case 'image':case 'camera':case 'document':return pickAttachment(act);
    case 'remove':case 'removeDocument':attachmentDraft(current).splice(Number(j),1);syncDraft();break;
    case 'previewDocument':return previewDocument(i,j);
    case 'clearAttachments':unsent.delete(current);syncDraft();break;
    case 'zoom':return open('zoom','图片',photo(btn.src,'preview'));
    case 'settings':return settings();
    case 'backup':return backupSheet();
    case 'about':return aboutBaili();
    case 'ledger':return openLedger(btn.dataset.scope||(!isChat()?'all':'here'));
    case 'ledgerMore':return moreEntries();
    case 'orangeUsage':return orangeAccount(btn);
    case 'ledgerRates':return openRates();
    case 'saveRates':return saveRates();
    case 'ledgerBack':return openLedger(ledgerScope);
    case 'api':return openAPI();
    case 'model':if(!isChat())return pairSheet();
    case 'modelChat':return open('model','模型与推理',modelFields()+cta('saveModel','check','保存')+row('api','key-round','聊天 API'));
    case 'saveModel':return saveSettings(false);
    case 'saveApi':return saveSettings(true);
    case 'clear':return confirmSheet('移除密钥？','聊天记录会保留。','clearNow');
    case 'clearNow':resetReview();resetGallery();info=await call('saveApi',{base:info.base,clear:true});closeSheet();paint();break;
    case 'personas':return personas();
    case 'gallery':return gallerySheet();
    case 'removeGallery':galleryDraft=null;updateControls();break;
    case 'usePersona':return usePersona(id);
    case 'editPersona':return editPersona(id);
    case 'duplicatePersona':return editPersona(null,id);
    case 'savePersona':return savePersona(id);
    case 'removePersona':return removePersona(id);
    case 'deletePersona':return deletePersona(id);
    case 'memory':return memory();
    case 'dismissMemory':case 'acceptMemory':case 'editOffer':case 'saveOffer':return handleOffer(act,i);
    case 'saveMemory':return saveMemory();
    case 'pair':return pairSheet();
    case 'scan':case 'scanAlbum':case 'manual':{
      const error=$('#pairError');
      error.hidden=true;
      try{ info=await (act==='manual'?call('pair',{raw:$('#paircode').value}):call(act)); }
      catch(e){
        if(e.message==='已取消')return;
        if(!error.isConnected)throw e;
        error.hidden=false;error.textContent=e.message;return;
      }
      closeSheet();controls();paint();toast('已配对 '+info.pc.name);break;
    }
    case 'unpair':
      if([...active.keys()].some(id=>cache.get(id).mode==='work'))return toast('请先停止正在进行的电脑任务');
      return confirmSheet('解除本机配对？','手机将移除连接信息。也可在电脑端撤销授权。','forget');
    case 'forget':info=await call('unpair');closeSheet();controls();paint();break;
    case 'send':return send();
    case 'retry':return send(true);
    case 'retryOffline':return send(true,'',true);
    case 'copy':return copyMessage(current.messages[i].text);
    case 'copyParts':return copySheet(current.messages[i].text);
    case 'copyBlock':{
      const block=btn.nextElementSibling;
      return copyMessage(block.matches('pre')?block.textContent:block.innerText.trim());
    }
    case 'download':{
      const m=current.messages[i],f=m.files[j];
      if(!info.pc)return pairSheet();
      await call('download',{name:f.name,path:'/jobs/'+m.job+'/files/'+f.id});
      toast('已保存 '+f.name);break;
    }
    case 'close':closeSheet();break;
  }
}
feed.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.repeat&&e.target.matches('[data-act=webLink]'))e.target.click();
});
document.addEventListener('click',e=>{
  if(modal==='backup'&&!veil.contains(e.target))return;
  if(e.target===veil)return closeSheet();
  const btn=e.target.closest('[data-act]');
  if(!btn||!current)return;
  if(btn.dataset.act==='webLink'){
    e.preventDefault();
    const selection=window.getSelection();
    if(selection?.rangeCount&&!selection.isCollapsed&&selection.getRangeAt(0).intersectsNode(btn))return;
  }
  if(btn.dataset.act==='zoom'&&modal==='zoom')return closeSheet();
  if(btn.dataset.wait)return;
  // The send control becomes a stop button while a request runs.
  if(!['send','retry'].includes(btn.dataset.act)) btn.dataset.wait='1';
  handle(btn).catch(warn).finally(()=>delete btn.dataset.wait);
});
draft.addEventListener('input',()=>{
  if(!draft.value.trim())textOnly.delete(current);
  draft.style.height='auto';draft.style.height=draft.scrollHeight+'px';updateControls();
});
draft.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&e.ctrlKey&&!e.isComposing&&veil.hidden&&!active.has(current.id))send().catch(warn);
});
window.bailiBack=()=>{
  if(!veil.hidden)closeSheet();
  else if(document.activeElement===draft)draft.blur();
  else call('exit').catch(warn);
};
async function start(){
  try{info=await call('info');}catch(e){warn(e);}
  const recovered=await backup.recover();
  await openDB();
  await switchTo(pref.mode);
  if(recovered?.summary)backupReport(recovered.summary);
  else if(recovered?.message)toast(recovered.message);
}
start().catch(warn);
