'use strict';

// Suggestions live only on the current page. They never become part of a chat message.
const offers=new WeakMap();
function memoryEntries(t,shared=t.shared!==false){
  return (shared?profileFor(t).memories:t.privateMemories)||[];
}
function setMemoryEntries(t,shared,entries){
  if(shared)profileFor(t).memories=entries;
  else t.privateMemories=entries;
}
function memoryNorm(text){
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g,'').replace(/[。.!！?？,，;；]+$/,'');
}
function memoryScope(t){
  return {persona:t.personaId,shared:t.shared!==false};
}
function sameScope(t,scope){
  return scope&&pref.memorySuggestions!==false&&scope.persona===t.personaId&&scope.shared===(t.shared!==false);
}
function knownMemory(t,text){
  const norm=memoryNorm(text);
  const notes=t.shared===false?t.privateNotes:profileFor(t).notes;
  return !norm||memoryEntries(t).some(x=>memoryNorm(x.text)===norm)||
    (notes||'').split(/\r?\n/).some(line=>memoryNorm(line)===norm);
}
function memoryCandidate(t,m,scope,entries,suggestion){
  const user=t.messages[t.messages.length-2];
  if(!sameScope(t,scope)||!user||user.role!=='user'||m.search||m.requestPicture||attachmentsOf(user).length)return;
  const raw=user.text.trim();
  if(!raw||/(?:别|勿|无需|不要|不用|不许|禁止).{0,6}(?:保存|记住|记下|记忆|记录)|忘掉|忘记|不留档/.test(raw))return;
  if(!suggestion){
    // Some providers ignore the optional suffix. Only fall back for a direct request.
    const match=raw.match(/^(?:请|麻烦)?(?:你|白璃)?(?:帮我)?(?:记住|记一下|记下来)[：:，,\s]*(.{2,160})$/u);
    if(!match||/[?？]$/.test(raw))return;
    suggestion={text:match[1].trim(),replace:0};
  }
  const {text,replace}=suggestion;
  if(!memoryNorm(text)||text.length>160||knownMemory(t,text))return;
  const sensitive=/密码|口令|验证码|密钥|私钥|身份证|银行卡|银行账号|精确住址|家庭住址|api[ _-]?key|pass(word|code)|secret|sk-[\w-]{12,}|[\d]{11,}/i;
  if(sensitive.test(raw)||sensitive.test(text))return;
  const old=replace?entries[replace-1]:null;
  if(replace&&!old)return;
  offers.set(m,{...scope,text,old});
}
function activeOffer(t,m){
  const offer=offers.get(m);
  if(!offer)return;
  if(!sameScope(t,offer)||knownMemory(t,offer.text)||
    (offer.old&&!memoryEntries(t).some(x=>x.id===offer.old.id&&x.text===offer.old.text))){
    offers.delete(m);
    return;
  }
  return offer;
}
function offerLabel(t,o){
  return o.shared?profileFor(t).name+' · 同人设共享':'仅此对话';
}
function memoryOfferHTML(t,m,i){
  const o=activeOffer(t,m);
  if(!o)return '';
  const index='data-i="'+i+'"';
  return '<section class="memoryOffer" aria-label="记忆建议">'+
    '<div class="offerLabel">'+icon('book-heart')+'<b>'+(o.old?'建议更新记忆':'建议记住')+'</b><small>'+esc(offerLabel(t,o))+'</small></div>'+
    (o.old?'<div class="offerOld">原来：'+esc(o.old.text)+'</div>':'')+
    '<div class="offerText">'+esc(o.text)+'</div>'+
    '<div class="offerButtons"><button data-act="dismissMemory" '+index+'>忽略</button>'+
    tool('editOffer','pencil','编辑建议',index)+
    '<button class="offerSave" data-act="acceptMemory" '+index+'>'+icon('check')+(o.old?'确认更新':'保存记忆')+'</button></div></section>';
}
function refreshSuggestions(t){
  if(!t||t.mode!=='chat')return;
  for(const other of cache.values()){
    if(other.mode==='chat')for(const msg of other.messages)if(offers.has(msg))activeOffer(other,msg);
  }
  if(current===t)paint(t,true);
}
async function handleOffer(act,i){
  const t=current,m=t.messages[i],o=activeOffer(t,m);
  if(!o){refreshSuggestions(t);return toast('建议已失效');}
  if(act==='dismissMemory'){offers.delete(m);return refreshSuggestions(t);}
  if(act==='editOffer'){
    open('editOffer','编辑记忆建议','<label>'+esc(offerLabel(t,o))+'<input id="offerText" maxlength="160" value="'+esc(o.text)+'"></label>'+
      '<button class="primary" data-act="saveOffer" data-i="'+i+'">'+icon('check')+'保存记忆</button>');
    return;
  }
  const text=act==='saveOffer'?$('#offerText').value.trim():o.text;
  if(!memoryNorm(text)||text.length>160)return toast('请填写 1 至 160 字的记忆');
  if(knownMemory(t,text))return toast('记忆本里已有相同内容');
  const before=memoryEntries(t);
  if(!o.old&&before.length>=24)return toast('已有 24 条，请先整理记忆本');
  const next=o.old?before.map(x=>x.id===o.old.id?{...x,text}:x):
    [...before,{id:Date.now().toString(36)+Math.random().toString(36).slice(2,9),text}];
  setMemoryEntries(t,o.shared,next);
  try{
    if(o.shared)remember();
    else await dbOp('put',t);
  }catch(e){
    setMemoryEntries(t,o.shared,before);
    return toast('记忆未保存，请检查手机存储空间');
  }
  offers.delete(m);
  if(current===t&&modal==='editOffer')closeSheet();
  refreshSuggestions(t);
  toast(o.old?'已更新记忆':'已保存到'+(o.shared?'共享记忆':'本对话记忆'));
}
