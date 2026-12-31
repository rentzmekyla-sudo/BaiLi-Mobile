'use strict';

// Only the local app can bind a generated file to an edit. The model can
// propose text; neither its response nor a restored draft grants file access.
const editSuggestions=new WeakMap();
function editableArt(m){
  return m?.role==='assistant'&&m.state==='done'&&m.drawing&&m.messageId&&!m.omittedFile&&isDrawingFile(m.file);
}
function editArtButton(m,i){
  if(!editableArt(m))return '';
  return '<button data-act="editArt" data-i="'+i+'" data-id="'+esc(m.messageId)+'">'+icon('pen-line')+'修改这张</button>';
}
function latestArt(t,end=t.messages.length){
  for(let i=end-1;i>=Math.max(0,end-24);i--){
    const m=t.messages[i];
    if(m.role==='assistant'&&m.drawing&&m.state==='done')return editableArt(m)?m:null;
  }
  return null;
}
function redrawDescription(t,drawing){
  if(!drawing.editId)return drawing.description||drawing.prompt;
  const parts=[drawing.description||drawing.prompt];
  let id=drawing.editId;
  for(let i=t.messages.length-1;i>=0&&id;i--){
    const m=t.messages[i];
    if(m.messageId!==id||!m.drawing)continue;
    parts.unshift(m.drawing.description||m.drawing.prompt);
    id=m.drawing.editId;
  }
  return parts.join('\n调整：').slice(0,4000);
}
function editBase(){
  const cfg=pref.drawing;
  return cfg.profile==='picpi'?picpiBase:cfg.useChat?info.base:info.imageBase;
}
function editHost(){
  try{return new URL(editBase()).host;}catch{return '';}
}
function editContext(t,m,automatic){
  if(!editableArt(m)||t!==current||t.mode!=='chat'||!t.messages.includes(m))
    throw Error('找不到这张成图，请重新选择。');
  return {thread:t,persona:profileFor(t),epoch:galleryEpoch,id:m.messageId,file:m.file,
    cfg:pref.drawing,model:pref.drawing.model,base:editBase(),automatic};
}
function checkEdit(t,ctx,pending=false){
  if(!ctx||t!==current||ctx.thread!==t||t.mode!=='chat'||ctx.epoch!==galleryEpoch||
     ctx.persona!==profileFor(t)||ctx.persona.id!==t.personaId||ctx.cfg!==pref.drawing||
     ctx.base!==editBase()||ctx.model!==pref.drawing.model||!editHost()||!canDraw()||
     (ctx.automatic&&pref.chatDraw===false))
    throw Error('对话、人设或生图设置已更改，请重新选择底图。');
  const m=t.messages.find(x=>x.messageId===ctx.id);
  // The pending user/assistant pair was appended after the draft was shown.
  const end=t.messages.length-(pending?2:0);
  if(!editableArt(m)||m.file!==ctx.file||(ctx.automatic&&latestArt(t,end)!==m))
    throw Error('原图已变更或不可用，请重新选择。');
  return m;
}
function excludesEdit(text){
  return declinesArt(text)||wantsPlainText(text)||artCommand.test(text)||
    /脚本|代码|程序|项目|表格|报表|文档|文案|网页|界面|按钮|设置|背景(?:音乐|故事|资料|介绍)|动作(?:指令|计划)|台词|歌词|文章|小说|剧本|视频|音频|聊天记录|桌面背景|聊天背景|表情包|prompt|css|html/i.test(text)||
    /(?:别|不要|不用|不必|不许|先不|无需|禁止|不想|不需要|不准|不能|取消|停止).{0,12}(?:改|修|换|上传|发送|动|用原图)|不(?:修改|改图|修图|改了|修了|发图|上传)|(?:重画|重新画|重新生成|另画|再画|新画|画一张|提示词|教程|教我|告诉我|讨论|建议|方案|怎么|如何|为什么|能否|可不可以|能不能|可以吗|支持|吗[？?。]*$|[？?]|第.{1,3}张|上上张|前一张)/.test(text);
}
function quickEdit(t,text){
  if(t.mode!=='chat'||!text||text.length>4000||pref.chatDraw===false||!canDraw()||!editHost()||textOnly.has(t)||
     hasAttachments(t)||loadingAttachment.has(t)||stickerDrafts.has(t)||stickerTopic(text)||
     reviewDraft?.manual||galleryDraft||excludesEdit(text))return null;
  const s=text.replace(greetingName,'').replace(/\s/g,'');
  // Limit direct submission to concrete requests. Ambiguous requests can
  // still get a suggestion, which always needs confirmation.
  const fix=/(?:修复|修正|修好|改好|修一下|修一修|修掉|去掉|删掉|移除|只修|修下)/;
  const change=/(?:换成|改为|改成|换掉|换个|换一下|调成|替换|换背景|换场景|换衣服|换装|换发型|换颜色|改颜色|改一下|改下|修改|调整)/;
  const detail=/(?:手指|双手|左手|右手|双脚|脚|腿|胳膊|眼睛|脸|五官|衣服|服装|裙子|裙摆|背景|场景|姿势|动作|发型|头发|尾巴|翅膀|龙角|画面|构图|表情|鞋子|多余的手|多出来的手)/;
  const target=/(?:这张图|这张画|上一?张图?|刚才那张|原图|上图|这幅画)/;
  if(!/^(?:请|麻烦|帮我|给我|把|将|只|再|让|先|修|改|调整|换|去掉|删掉|移除|保持|保留|其他|其它|这张|上一?张|原图|上图|这幅画|刚才那张)/.test(s))return null;
  if(!(fix.test(s)||change.test(s)))return null;
  const source=latestArt(t);
  if(!source)return null;
  // Unqualified requests must follow the image or a review of that image.
  if(target.test(s))return source;
  const prev=last(t);
  return detail.test(s)&&(prev===source||prev?.reviewId===source.messageId)?source:null;
}
function retryEditIntent(t,text){
  return pref.chatDraw!==false&&!hasAttachments(t)&&!stickerDrafts.has(t)&&!textOnly.has(t)&&
    !reviewDraft&&!galleryDraft&&/^(?:再|重新)?(?:试试|试一下|试试看|改一次|修一次|重试)(?:吧)?[！!。]*$/.test(text);
}
function renderEditDraft(m){
  const box=$('#editDraft');
  box.hidden=!m;
  if(!m){box.replaceChildren();delete box.edit;return;}
  const ctx=box.edit;
  if(ctx?.file===m.file&&ctx.id===m.messageId&&ctx.base===editBase()&&ctx.cfg===pref.drawing&&
     ctx.thread===current&&ctx.epoch===galleryEpoch)return;
  box.edit=editContext(current,m,true);
  box.innerHTML='<img alt="修改底图" src="/generated/'+m.file+'"><div><strong>修改上一张 · 可能计费</strong>'+
    '<small>原图发给 '+esc(editHost())+'</small></div><button data-act="textOnly">只发文字</button>';
}
function openEdit(ctx,prompt='',fromChat=false){
  if(active.has(current.id))return toast('请等当前回复结束');
  if(!canDraw()||!editHost())return artConfig();
  checkEdit(current,ctx);
  open('editArt','修改这张',`
    <div class="editSource"><img alt="修改底图" src="/generated/${ctx.file}"></div>
    <label>修改要求<textarea id="editPrompt" rows="3" maxlength="4000"
      placeholder="例如：只修复双脚，保留人物、姿势和背景"></textarea></label>
    <p class="editNote">原图将发给 <b>${esc(editHost())}</b> · ${esc(ctx.model)}，可能计费。结果另存为新图，其他细节也可能变化。</p>
    ${cta('confirmEdit','pen-line','确认修改')}`);
  const input=$('#editPrompt'),btn=sheet.querySelector('[data-act=confirmEdit]');
  input.value=prompt;
  const img=sheet.querySelector('.editSource img');
  const update=()=>{btn.disabled=!input.value.trim()||!img.naturalWidth;};
  img.onload=input.oninput=update;
  img.onerror=()=>{
    btn.disabled=true;
    img.parentElement.textContent='原图已丢失或无法打开，请重新选择。';
  };
  btn.edit=ctx;
  btn.fromChat=fromChat;
  update();
}
function showEditSuggestion(t,m,op,result){
  const prompt=typeof result.editPrompt==='string'?result.editPrompt.trim():'';
  if(!offerImageEdit(m)||!op.edit||last(t)!==m||!prompt||prompt.length>4000||
     result.searchQuery!=null||result.viewRefId||result.drawPrompt||result.drawRefId)
    throw Error('这次修改建议无效或已过期，请在原图下点「修改这张」。');
  checkEdit(t,op.edit);
  editSuggestions.set(m,{ctx:op.edit,prompt});
  m.text='我建议这样改：'+prompt;
  m.state='done';
}
function editSuggestionHTML(t,m,i){
  const suggestion=editSuggestions.get(m);
  if(!suggestion||last(t)!==m)return '';
  const {ctx}=suggestion;
  try{checkEdit(t,ctx);}catch{return '';}
  return `<button class="editSuggestion" data-act="editSuggestion" data-i="${i}">
    <img alt="修改底图" src="/generated/${ctx.file}">
    <span><b>查看底图和修改要求</b><small>可调整要求，确认后才会提交</small></span>${icon('chevron-right')}</button>`;
}
function submitArtEdit(ctx,prompt,fromChat=false){
  const t=current;
  if(active.has(t.id)||sending)return;
  const source=checkEdit(t,ctx);
  if(!prompt||prompt.length>4000)return toast('请填写 4000 字以内的修改要求');
  const cfg=pref.drawing;
  const drawing={model:cfg.model,useChat:cfg.useChat,editId:ctx.id,refChoice:'none',description:prompt,
    prompt:'请直接编辑所附原图。只改动以下要求涉及的内容，尽量保留其他区域、人物特征、构图和画风。\n修改要求：'+prompt};
  if(cfg.profile==='picpi')drawing.provider='picpi';
  for(const [key] of artFields){
    const value=key==='size'?source.drawing.size:cfg[key];
    if(value)drawing[key]=value;
  }
  if(artConflict(drawing))return toast(artConflictText);
  const time=Date.now(),m={role:'assistant',text:'',state:'running',drawing,time};
  t.messages.push({role:'user',text:prompt,drawing:true,time},m);
  if(fromChat){
    draft.value='';searchOverride.delete(t);textOnly.delete(t);
  }
  if(!reviewDraft?.manual)reviewDraft=null;
  closeSheet();syncDraft();paint(t,true,true);
  return run(t,m,false,null,null,ctx);
}
