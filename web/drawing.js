'use strict';
const drawingDrafts=new Map();
const textOnly=new WeakSet();
const isDrawingFile=f=>typeof f==='string'&&/^[a-f0-9]{32}\.(png|jpg|webp)$/.test(f);
const canDraw=()=>pref.drawing.profile==='picpi'?info.hasPicpiKey:pref.drawing.useChat?info.hasKey:info.hasImageKey;
const picpiBase='https://api.picpi.top/v1';
const picpiModel='gpt-image-2.6-sunburst';
const artPreset=Object.freeze({
  model:'gpt-image-1',useChat:true,size:'',quality:'',output_format:'',background:''
});
const artStyles={
  soft:['清透日系','清透柔和的日系插画，细腻的线条和发丝，色彩自然，光影温暖，氛围宁静治愈。'],
  chibi:['Q 版','圆润可爱的 Q 版插画，简洁干净的线条，柔和彩色阴影，表情生动。'],
  watercolor:['淡彩水彩','纸面水彩画，透明轻盈的叠色，自然晕染的边缘，保留明亮的纸白。'],
  custom:['我的画风',''],off:['不添加画风','']
};
const styleText=(s=pref.artStyle)=>s.preset==='custom'?s.custom:artStyles[s.preset][1];
const artFields=[
  ['size','artSize','画幅',[['1024x1024','方图 1:1'],['1024x1536','竖图 2:3'],['1536x1024','横图 3:2']]],
  ['quality','artQuality','质量',[['low','低'],['medium','中'],['high','高']]],
  ['output_format','artFormat','输出格式',[['png','PNG'],['jpeg','JPEG'],['webp','WebP']]],
  ['background','artBackground','背景',[['opaque','不透明'],['transparent','透明']]]
];
function artProfile(profile,custom,picpi){
  return {...(profile==='picpi'?picpi:profile==='custom'?custom:artPreset),profile,custom,picpi};
}
{
  const old=pref.drawing;
  const legacy=old&&!old.profile;
  const profile=legacy?'custom':old?.profile||'default';
  const source=legacy?old:old?.custom||{};
  // Keep the previous custom text even if the built-in model was selected at upgrade.
  if(!pref.artStyle){
    const saved=typeof source.style==='string'?source.style.trim():'';
    const preset=profile==='custom'&&saved?'custom':legacy?'off':'soft';
    pref.artStyle={preset,custom:saved};
  }
  const custom={...artPreset};
  for(const key of Object.keys(custom)){
    if(typeof source[key]===typeof custom[key])custom[key]=source[key];
  }
  const picpi={...artPreset,model:old?.picpi?.model||picpiModel,size:'1024x1024',useChat:false};
  pref.drawing=artProfile(profile,custom,picpi);
}
function artOptions(cfg){
  return '<div class="artOpts">'+artFields.map(([key,id,label,list])=>
    `<label>${label}<select id="${id}"><option value="">模型默认</option>${list.map(([v,text])=>
      `<option value="${v}" ${cfg[key]===v?'selected':''}>${text}</option>`).join('')}</select></label>`).join('')+'</div>';
}
function readArtOptions(){
  const options={};
  for(const [key,id] of artFields)options[key]=$('#'+id).value;
  return options;
}
function artConflict(options){
  return options.output_format==='jpeg'&&options.background==='transparent';
}
const artConflictText='透明背景请选 PNG 或 WebP，或将背景改为不透明';

// Match requests addressed to the app, never a model's reply or an attachment.
const artCommand=/^\/(?:draw|image)\s+/i;
function followupDrawing(t,text){
  const brief=text.replace(/[\s，,。！!？?~～]/g,'');
  const tryAgain=/^(?:现在|那|好了|已经|我)?(?:刚刚?|现在|已经)?(?:更新(?:好)?了|升级了|设置好了|配好了)?(?:再|你再|你)?(?:试试|试一下|试试看)(?:看|能不能用|能用吗|能不能画|能不能画了|能不能用了|吧|呢|下)*$/;
  const usePrevious=/^(?:那|就|请|现在|直接|帮我|给我)*(?:按|照|用|根据)(?:照|着)?(?:刚才|刚刚|上面|之前|这|那|你给|上次)(?:你写|给我|写|给|的|这|那|段|个|份|提示词|描述|画面|内容|来|直接|帮我|给我)*(?:画|画图|生成|生图|出图)(?:一张|吧|一下|出来|看看)*$/;
  if(brief.length>50||!(tryAgain.test(brief)||usePrevious.test(brief)||/^(?:那就|直接|继续|开始|再)(?:画吧|画一张|画出来吧|生成吧|画)$/.test(brief)))return false;
  for(const m of t.messages.slice(-6).reverse()){
    if(m.role!=='assistant')continue;
    if(m.drawing)return m.drawing.editId&&m.state!=='done'?false:redrawDescription(t,m.drawing);
    if(m.state!=='done'||!/(?:绘画|画图|绘图|插画|生图|画风|画面|提示词|生成图片|创建图片|立绘)/.test(m.text))break;
    const block=md.parse(m.text,[]).find(x=>x.type==='blockquote_open'||x.type==='fence');
    if(!block?.map)continue;
    const desc=block.type==='fence'?block.content.trim():m.text.split(/\r?\n/).slice(...block.map).map(line=>line.replace(/^\s*>\s?/, '')).join('\n').trim();
    if(desc&&desc.length<=4000)return desc;
  }
  return false;
}
function imageOnly(text){
  return /只(?:要|发|给|回|出)(?:一张)?(?:图片|图像|原图|图)|(?:不(?:要|用|必)|无需|别)(?:加|带|附|写|说|配)?(?:配文|文案|文字|说明|聊天|说话)|^\/(?:image|draw)\s/i.test(text);
}
function declinesArt(text){
  return /(?:只(?:发|用|要|写|给|回复|输出)(?:我|一段)?(?:文字|文本|提示词)|(?:别|不要|不用|无需|不想|禁止|不需要|不必|不许).{0,8}(?:画|绘制|生成|生图|出图))/.test(text);
}
function allowArtTool(t,request){
  return t.mode==='chat'&&pref.chatDraw!==false&&!!canDraw()
    &&!request.textOnly&&!validSticker(request.sticker)&&!stickerTopic(request.text)
    &&!attachmentsOf(request).length&&!declinesArt(request.text);
}
const greetingName=/^(?:白璃|璃璃|小璃|龙龙|大肥龙)(?:[，,、！!：:~～呀啊\s]+|(?=给我|帮我|请|能不能|麻烦|画一|画个|画张))/;
function chatDrawing(t,text){
  if(!text||t.mode!=='chat'||hasAttachments(t)||textOnly.has(t)||stickerDrafts.has(t)||
     stickerTopic(text)||pref.chatDraw===false||declinesArt(text))return false;
  if(artCommand.test(text))return true;
  const followup=followupDrawing(t,text);
  if(followup)return followup;
  if(/提示[词語语]|咒语|prompt|教程|教我|怎么|如何|为什么|什么是|多少钱|收费|代码|脚本|按钮|报错|(?:不要|别|不用|无需|不想|禁止|不需要|不必).{0,8}(?:画|绘制|生成|生图|出图)/i.test(text))return false;
  if(/^(?:draw|paint|generate an? (?:image|picture) of)\s+\S/i.test(text))return true;
  const name=profileFor(t).name;
  let s=(text.startsWith(name)?text.slice(name.length):text.replace(greetingName,''))
    .replace(/\s+/g,'').replace(/^[，,、！!：:~～呀啊]+/,'');
  s=s.replace(/^(?:你)?(?:可以|可不可以|能不能|能|请你|请|麻烦你|麻烦|我想让你|我想看|我想要|我想)?(?:帮我|给我|为我|替我)?(?:直接|现在|再)?/,'');
  if(info.hasKey&&/^(?:画|生成|来)(?:一?张|一?幅|一个|下|一下)?(?:图|画)?[吧呀啦啊。!！?？]*$/.test(s))return false;
  if(/^(?:画图|画画|生图|出图)[：:,，].+/.test(s))return true;
  if(/^(?:画图|画画|画风|画面|画质|画家|画师|画法|画布|画笔|画作|画的|画过|画得|画完|画好|画了|画出来|画吗|画什么|画一张图要|画不了|画不出)/.test(s))return false;
  if(/^(?:画|绘制|绘一).+/.test(s))return true;
  return /^(?:生成|制作|做|来)(?:一?[张幅个])?.{0,120}(?:图片|图像|插画|海报|头像|壁纸|照片|立绘|画像|表情包|封面|张图|幅画|的图|的画)/.test(s);
}

function pictureDescription(t,prompt){
  const subject=prompt.replace(artCommand,'').replace(greetingName,'')||prompt;
  const baili=/(?:白璃|大肥龙|璃璃|小璃|龙龙)/.test(subject)
    ||(profileFor(t).id==='baili'&&/(?:画|绘制|生成).{0,24}(?:你自己|你的|自画像|你[吧呀啦。！!？?]*$)/.test(subject));
  if(!baili||/银白.{0,8}发/.test(subject))return subject;
  return subject+'\n白璃是一位白龙娘，银白长发、紫色眼睛、白色弯角、淡紫龙翼、白色大尾巴，通常穿白色长裙。服装和场景以本次描述为准。';
}

function artConfig(back=false,initial=pref.drawing.profile){
  const cfg=pref.drawing.custom;
  open('artConfig','生图设置',`
    <div class="artModes" role="group" aria-label="常用生图配置">
      <button id="artDefault">白璃默认</button><button id="artPicpi">PicPi</button><button id="artCustom">我的配置</button>
    </div>
    <div id="picpiPane">
      <label>PicPi 生图密钥<input id="picpiKey" type="password" autocomplete="off" spellcheck="false" placeholder="${info.hasPicpiKey?'已加密保存，留空沿用':'填写 PicPi 的 API Key'}"></label>
      <label>生图模型<input id="picpiName" type="text" maxlength="128" spellcheck="false" autocapitalize="none" value="${esc(pref.drawing.picpi.model)}"></label>
      <p>${picpiBase}</p>
    </div>
    <div id="artBuiltIn">
      <dl class="artSummary">
        <dt>模型</dt><dd>${esc(artPreset.model)}</dd>
        <dt>接口</dt><dd>沿用聊天接口和密钥</dd>
        <dt>出图参数</dt><dd>由模型决定</dd>
      </dl>
      ${info.hasKey?'':row('api','key-round','设置聊天 API')}
      <button id="copyArtDefault">${icon('copy')}复制到我的配置并编辑</button>
    </div>
    <div id="artMine">
      <label>模型名称<input type="text" id="artName" spellcheck="false" autocapitalize="none" maxlength="128" value="${esc(cfg.model)}" placeholder="例如 gpt-image-1"></label>
      <label class="check"><input type="checkbox" id="sameApi" ${cfg.useChat?'checked':''}>沿用聊天接口和密钥</label>
      <div id="sharedArt"><p>${esc(info.base||baseURL)} · ${info.hasKey?'已配置':'缺少聊天密钥'}</p>
        ${info.hasKey?'':row('api','key-round','设置聊天 API')}</div>
      <div id="privateArt">
        <label>生图接口地址<input type="url" id="artBase" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://api.openai.com/v1" value="${esc(info.imageBase||'')}"></label>
        <label>生图 API 密钥<input type="password" id="artKey" autocomplete="off" placeholder="${info.hasImageKey?'已加密保存，留空沿用':'填写生图服务提供的密钥'}"></label>
        <p>文生图用 /images/generations，带参考图用 /images/edits。</p>
      </div>
      ${artOptions(cfg)}
    </div>
    <div class="artDefaults">
      <label class="artStyleRow">默认画风
        <select id="stylePreset">${Object.entries(artStyles).map(([id,[name]])=>`<option value="${id}">${name}</option>`).join('')}</select>
      </label>
      <textarea id="artStyle" aria-label="画风提示词" rows="3" maxlength="500" placeholder="例如：水彩质感，柔和的晨光"></textarea>
      <label class="check"><input type="checkbox" id="chatDraw" ${pref.chatDraw!==false?'checked':''}>允许白璃自主画图</label>
      <label class="artStyleRow">成图回看
        <select id="artReview">
          <option value="off">关闭</option>
          <option value="manual">手动</option>
          <option value="auto">自动一次</option>
        </select>
      </label>
      <p id="reviewHint">手动点选成图，或在画完后自动选中最近一张。仅随下一条普通消息发送压缩图给聊天服务商，可能计费。发送前可以移除。</p>
    </div>
    ${cta('saveArt','check',back?'保存并返回画图':'保存设置')}
    ${info.hasImageKey?'<button id="artClear" class="danger" data-act="clearArt">移除独立生图密钥</button>':''}
    ${info.hasPicpiKey?'<button id="picpiClear" class="danger" data-act="clearPicpi">移除 PicPi 密钥</button>':''}`);
  $('#artName').dataset.back=back?'1':'';
  $('#artReview').value=pref.artReview;
  const style=$('#artStyle'),preset=$('#stylePreset');
  style.dataset.custom=pref.artStyle.custom;
  preset.value=pref.artStyle.preset;
  preset.onchange=()=>{
    style.hidden=preset.value==='off';
    style.value=styleText({preset:preset.value,custom:style.dataset.custom});
  };
  style.oninput=()=>{
    preset.value='custom';
    style.dataset.custom=style.value;
  };
  preset.onchange();
  const sync=()=>{
    $('#sharedArt').hidden=!$('#sameApi').checked;
    $('#privateArt').hidden=$('#sameApi').checked;
  };
  const mineKey=$('#artKey'),picKey=$('#picpiKey');
  const choose=profile=>{
    const custom=profile==='custom',pic=profile==='picpi';
    mineKey.id=pic?'customKey':'artKey';
    picKey.id=pic?'artKey':'picpiKey';
    $('#artDefault').setAttribute('aria-pressed',String(!custom&&!pic));
    $('#artPicpi').setAttribute('aria-pressed',String(pic));
    $('#artCustom').setAttribute('aria-pressed',String(custom));
    $('#artBuiltIn').hidden=custom||pic;
    $('#picpiPane').hidden=!pic;
    if($('#picpiClear'))$('#picpiClear').hidden=!pic;
    $('#artMine').hidden=!custom;
    if($('#artClear'))$('#artClear').hidden=!custom;
  };
  $('#artDefault').onclick=()=>choose('default');
  $('#artPicpi').onclick=()=>choose('picpi');
  $('#artCustom').onclick=()=>choose('custom');
  $('#copyArtDefault').onclick=()=>{
    $('#artName').value=artPreset.model;
    $('#sameApi').checked=artPreset.useChat;
    for(const [key,id] of artFields)$('#'+id).value=artPreset[key];
    sync();choose('custom');
    sheet.scrollTop=0;
  };
  $('#sameApi').onchange=sync;
  choose(initial);sync();
}

async function saveArtConfig(){
  const back=$('#artName').dataset.back==='1',customMode=!$('#artMine').hidden;
  const artStyle={preset:$('#stylePreset').value,custom:$('#artStyle').dataset.custom.trim()};
  if(artStyle.preset==='custom'&&!artStyle.custom)return toast('请填写画风，或选择「不添加画风」');
  const chatDraw=$('#chatDraw').checked;
  const artReview=$('#artReview').value;
  let {custom,picpi}=pref.drawing;
  const pic=!$('#picpiPane').hidden;
  if(pic){
    const model=$('#picpiName').value.trim(),key=$('#artKey').value.trim();
    if(!model)return toast('请填写 PicPi 生图模型');
    if(!key&&!info.hasPicpiKey)return toast('请填写 PicPi 生图密钥');
    if(key)info=await call('saveImageApi',{provider:'picpi',base:picpiBase,key});
    picpi={...picpi,model};
  }else if(customMode){
    const model=$('#artName').value.trim(),useChat=$('#sameApi').checked;
    if(!model)return toast('请填写生图模型名称');
    custom={model,useChat,...readArtOptions()};
    if(artConflict(custom))return toast(artConflictText);
    if(!useChat){
      const base=$('#artBase').value.trim().replace(/\/+$/,'').replace(/\/images\/generations$/,'');
      const key=$('#artKey').value.trim();
      if(!base)return toast('请填写生图接口地址');
      if(!key&&!info.hasImageKey)return toast('请填写生图 API 密钥');
      if(!key&&base!==info.imageBase)return toast('更换接口地址后，请重新填写密钥');
      info=await call('saveImageApi',{base,key});
    }
  }
  const last=pref.drawing,lastStyle=styleText();
  if(artReview!==pref.artReview)resetReview();
  Object.assign(pref,{artStyle,chatDraw,artReview});
  pref.drawing=artProfile(pic?'picpi':customMode?'custom':'default',custom,picpi);
  // Let untouched draft options follow the new settings without losing one-off edits.
  for(const d of drawingDrafts.values()){
    for(const [key] of artFields)if(d[key]===last[key])d[key]=pref.drawing[key];
    if(d.style===lastStyle)d.style=styleText();
  }
  remember();closeSheet();paint(current,true);
  if(back)drawSheet();
  toast('已保存生图设置');
}

function drawSheet(repeat){
  if(!isChat()||active.has(current.id))return toast('请等当前回复结束');
  const cfg=pref.drawing;
  const d=repeat?{...repeat,prompt:repeat.description||repeat.prompt,style:repeat.style||''}
    :drawingDrafts.get(current.id)||{...cfg,prompt:draft.value.trim(),style:styleText()};
  const style=d.style||styleText();
  open('draw','画图',`
    <div class="refForm">
    ${row('artConfig','sparkles',cfg.profile==='picpi'?'PicPi':cfg.profile==='default'?'白璃默认':'我的配置',cfg.model)}
    <label>画面描述<textarea id="artPrompt" rows="3" maxlength="4000" placeholder="想画什么？比如：冬日傍晚，窗外飘着雪。">${esc(d.prompt)}</textarea></label>
    <div id="drawRefs" class="refPicker"></div>
    <details class="refOptions"${artFields.some(([key])=>d[key])?' open':''}><summary>画幅、画质与输出格式</summary>
    ${artOptions(d)}
    </details>
    ${style?`<label class="check artStyleToggle"><input type="checkbox" id="artUseStyle" ${d.style?'checked':''}>添加画风提示词</label>
      <p id="artStyleHint">${esc(style)}</p>`:''}
    </div>
    ${canDraw()?cta('generate','image-plus','生成一张'):cta('artConfig','key-round','配置生图接口')}`);
  const refs=$('#drawRefs'),owner=profileFor(current);
  const update=()=>{
    const enabled=!!$('#artUseStyle')?.checked;
    if(style)$('#artStyleHint').hidden=!enabled;
    const prompt=$('#artPrompt').value,refChoice=refs.refs.choice;
    const selected=forPortrait(owner,prompt,refChoice);
    refs.querySelector('.refHead span').textContent=selected?'已选 · '+selected.label:'仅文字';
    refs.querySelector('.refHelp').textContent=selected?'生成时会将这张图发给生图服务。':
      refChoice==='auto'?'按人设设置自动选图，也可以点选一张。':'本次只按文字生成。';
    drawingDrafts.set(current.id,{prompt,...readArtOptions(),style:enabled?style:'',refChoice});
  };
  referencePicker(refs,owner,false,d.refChoice||d.refId||'auto',update);
  sheet.oninput=()=>{if(modal==='draw')update();};
}

async function generateDrawing(){
  const t=current;
  if(active.has(t.id)||!isChat()||sending)return;
  if(!canDraw())return artConfig(true);
  const prompt=$('#artPrompt').value.trim();
  if(!prompt)return toast('请先写下想画的内容');
  const style=$('#artUseStyle')?.checked?$('#artStyleHint').textContent:'';
  return submitDrawing(prompt,readArtOptions(),style,false,$('#drawRefs').refs.choice);
}
function drawingRequest(t,prompt,options,style,cfg=pref.drawing,choice='auto',request=prompt,modelChoice){
  const {model,useChat}=cfg;
  const drawing={prompt:pictureDescription(t,prompt),model,useChat};
  const ref=forPortrait(profileFor(t),prompt,choice,request,modelChoice);
  if(ref){
    drawing.refId=ref.id;
    drawing.refLabel=ref.label;
  }else drawing.refChoice='none';
  if(cfg.profile==='picpi')drawing.provider='picpi';
  if(style||prompt!==drawing.prompt)drawing.description=prompt;
  if(style){
    drawing.style=style;
    drawing.prompt+='\n\n画风：'+style;
  }
  for(const [key] of artFields)if(options[key])drawing[key]=options[key];
  return drawing;
}
async function submitDrawing(prompt,options,style,fromChat=false,choice='auto'){
  const t=current;
  if(prompt.length>4000)return toast('画面描述请控制在 4000 字以内');
  if(artConflict(options))return toast(artConflictText);
  const drawing=drawingRequest(t,prompt,options,style,pref.drawing,choice);
  const time=Date.now();
  const m={role:'assistant',drawing,time,state:'running',text:''};
  const original=fromChat?draft.value.trim():prompt;
  t.messages.push({role:'user',text:original,drawing:true,time},m);
  if(!t.title)t.title='画图 · '+original.slice(0,30);
  if(!fromChat)drawingDrafts.delete(t.id);
  if(fromChat||draft.value.trim()===prompt){
    draft.value='';
    textOnly.delete(t);
  }
  closeSheet();syncDraft();
  paint(t,true,true);
  return run(t,m);
}
function drawingHTML(m,i){
  const ready=isDrawingFile(m.file);
  const auth=!ready&&/\b(401|403)\b/.test(m.error||'');
  return `<small class="artMeta">${icon(m.drawing.editId?'pen-line':'image-plus')}${esc(m.drawing.model)}${m.drawing.size?' · '+esc(m.drawing.size.replace('x',' × ')):''}${m.drawing.editId?' · 原图修改':m.drawing.refLabel?' · 参考 '+esc(m.drawing.refLabel):''}</small>
  ${ready?`<button class="artThumb" data-i="${i}" data-act="viewArt" title="查看原图"><img src="/generated/${m.file}" alt="生成的图片"></button>`:''}
  ${m.omittedFile?'<small class="reviewStatus">备份未包含原图</small><p>'+esc(m.drawing.description||m.drawing.prompt)+'</p>':''}
  ${(ready||m.omittedFile)&&m.text?`<div class="prose artCaption">${md.render(m.text)}</div>`:''}
  ${m.state!=='running'?`<div class="artTools${ready?' artReady':''}">
    ${reviewButton(m,i)}
    ${editArtButton(m,i)}
    ${ready?`<button data-act="saveArtFile" data-i="${i}">${icon('download')}保存原图</button>`:''}
    ${auth?`<button data-act="${m.drawing.editId?'artConfig':'fixArt'}" data-i="${i}">${icon('key-round')}设置 PicPi</button>`:''}
    ${!ready&&m.drawing.editId&&!m.omittedFile?`<button data-act="retryEdit" data-i="${i}">${icon('rotate-ccw')}重新修改</button>`:
      `<button data-act="redraw" data-i="${i}">${icon('rotate-ccw')}${ready?'再画一张':m.omittedFile?'查看提示词':'编辑重试'}</button>`}</div>`:''}`;
}
function viewDrawing(i){
  const m=current.messages[i];
  if(!isDrawingFile(m?.file))return;
  open('zoom','原图',`<div class="artStage">
      <img alt="生成的图片" draggable="false" hidden>
      <span role="status">正在加载原图…</span>
    </div>
    <div class="artZoomHint" hidden></div>
    <div class="artViewerActions">
      ${reviewButton(m,i)}
      ${editArtButton(m,i)}
      <button class="primary" data-act="saveArtFile" data-i="${i}">${icon('download')}保存原图</button>
    </div>`);
  sheet.classList.add('artViewer');
  const heading=sheet.querySelector('.heading');
  heading.querySelector('h2').insertAdjacentHTML('afterend',`<div class="artZoomBar" role="group" aria-label="图片缩放" hidden>
    <button aria-label="缩小">−</button>
    <button aria-label="还原全图" title="还原全图">1×</button>
    <button aria-label="放大">${icon('plus')}</button>
  </div>`);
  const stage=sheet.querySelector('.artStage'),img=stage.querySelector('img');
  img.onerror=()=>{
    if(!stage.isConnected)return;
    stage.querySelector('span').textContent='原图已丢失或无法打开';
    sheet.querySelector('.artViewerActions').hidden=true;
  };
  img.onload=()=>{
    if(!stage.isConnected)return;
    stage.querySelector('span').hidden=true;
    img.hidden=false;
    attachArtZoom(stage,img);
  };
  img.src='/generated/'+m.file;
}
