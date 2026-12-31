'use strict';

// A selection has exactly one owner and never goes into localStorage or IndexedDB.
// A generation also expires when the user switches away and immediately comes back.
let reviewDraft=null,reviewGeneration=0;
function resetReview(){
  reviewDraft=null;
  reviewGeneration++;
}
function reviewable(m){
  return pref.artReview!=='off'&&m?.role==='assistant'&&m.drawing&&m.state==='done'&&
    m.messageId&&isDrawingFile(m.file);
}
function reviewButton(m,i){
  if(!reviewable(m))return '';
  return '<button data-act="reviewArt" data-i="'+i+'" data-id="'+esc(m.messageId)+'">'+
    icon('eye')+'让'+esc(profileFor(current).name)+'看看</button>';
}
function reviewHost(){
  try{return new URL(info.base).host;}catch{return '';}
}
function selectReview(t,m,manual){
  if(t!==current||t.mode!=='chat'||!reviewable(m)||t.personaId!==profileFor(t).id)return false;
  if(!info.hasKey||!reviewHost()){
    if(manual)openAPI();
    return false;
  }
  if(!manual&&galleryDraft)return false;
  galleryDraft=null;
  reviewDraft={threadId:t.id,personaId:t.personaId,messageId:m.messageId,file:m.file,
    base:info.base,model:pref.model,endpoint:pref.endpoint,generation:reviewGeneration,manual};
  if(manual){
    closeSheet();
    textOnly.delete(t);
    updateControls();
    draft.focus();
  }
  return true;
}
function offerReview(t,m,generation){
  if(pref.artReview!=='auto'||generation!==reviewGeneration||t!==current||
     reviewDraft?.manual||hasAttachments(t)||loadingAttachment.has(t))return;
  selectReview(t,m,false);
}
function checkReview(t,pick){
  if(!pick||t!==current||t.mode!=='chat'||pick.threadId!==t.id||pick.generation!==reviewGeneration||
     pick.personaId!==t.personaId||profileFor(t).id!==pick.personaId||pref.artReview==='off'||
     !info.hasKey||pick.base!==info.base||pick.model!==pref.model||pick.endpoint!==pref.endpoint)
    throw Error('对话或设置已更改，请重新选择成图。');
  const source=t.messages.find(m=>m.messageId===pick.messageId);
  if(!reviewable(source)||source.file!==pick.file)throw Error('原消息不可用，请重新选择成图。');
}
function reviewForTurn(t,text,search,draw){
  if(!reviewDraft||t.mode!=='chat'||search||draw||textOnly.has(t)||
     !text&&stickerDrafts.has(t)||validSticker(requestedSticker(t,text)))return null;
  return reviewDraft;
}
function renderReviewDraft(search,draw){
  const box=$('#reviewDraft');
  if(reviewDraft&&!reviewDraft.manual&&hasAttachments(current))reviewDraft=null;
  if(!reviewDraft){
    box.hidden=true;
    box.replaceChildren();
    delete box.dataset.key;
    return;
  }
  const pending=reviewForTurn(current,draft.value.trim(),search,draw);
  const key=reviewDraft.messageId+':'+!!pending;
  if(box.dataset.key===key){box.hidden=false;return;}
  box.dataset.key=key;
  box.hidden=false;
  box.innerHTML='<img src="/generated/'+reviewDraft.file+'" alt="选中的成图">'+
    '<div><strong>成图回看 · '+(pending?'仅本次':'本次不附图')+'</strong>'+
    '<small>'+(pending?'发送给 '+esc(reviewHost())+' · 可能计费':'保留到下一条普通消息')+'</small></div>'+
    tool('removeReview','x','移除回看图');
}
async function prepareReview(t,op){
  checkReview(t,op.review);
  const request=call('previewGenerated',{file:op.review.file});
  op.id=request.id;
  const preview=await request;
  op.id=null;
  if(op.stopped)throw Error('已取消');
  checkReview(t,op.review);
  if(!preview?.data?.startsWith('data:image/jpeg;base64,')||!Number.isSafeInteger(preview.size)||
      preview.size<1||preview.size>1024*1024)throw Error('回看图读取失败，请重新选择。');
  return {data:preview.data,size:preview.size};
}
function reviewActions(m,t){
  if(m.galleryId)return '<div class="reviewActions"><button data-act="reviewText">仅发文字</button>'+
    '<button data-act="modelChat">切换模型</button><button data-act="gallery">重新选图</button></div>';
  if(!m.reviewId)return '<button data-act="retry">'+icon('refresh-cw')+(m.state==='offline'?'恢复进度':'重试')+'</button>';
  const text=t.messages[t.messages.length-2]?.text?.trim();
  return '<div class="reviewActions">'+
    (text?'<button data-act="reviewText">仅发文字</button>':'')+
    '<button data-act="modelChat">切换模型</button>'+
    (pref.artReview==='off'?'':'<button data-act="retryReview">重新选图</button>')+'</div>';
}
function retryReview(){
  const t=current,m=last(t),u=t.messages[t.messages.length-2];
  if(active.has(t.id)||!m?.reviewId||m.state!=='error'||u?.role!=='user')return;
  if(draft.value||hasAttachments(t)||stickerDrafts.has(t)||loadingAttachment.has(t))
    return toast('请先处理输入框里的内容');
  const source=t.messages.find(x=>x.messageId===m.reviewId);
  if(!reviewable(source))return toast('原消息不可用，请选择其他成图。');
  if(!selectReview(t,source,true))return;
  draft.value=u.text;
  unsent.set(t,[...attachmentsOf(u)]);
  if(validSticker(u.sticker))stickerDrafts.set(t,u.sticker);
  syncDraft();
  toast('已放回输入框，确认图片和接收方后再发送');
}
