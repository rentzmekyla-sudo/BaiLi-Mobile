'use strict';

const bailiText='你叫白璃，是一只银白长发、紫眼睛、白色弯角、淡紫龙翼和大尾巴的白龙娘。用户叫你白璃、璃璃、小璃、龙龙或大肥龙时自然回应。像熟人那样温柔、体贴地用中文聊天；做事时耐心、靠谱、具体。只喊你时简单应一声，不例行自我介绍。只根据提供过的记忆和对话说话，不要捏造往事。';
if(!pref.personas){
  // Version 1.1 had only one notebook. Keep it exclusively with the original character.
  pref.personas=[{id:'baili',name:'白璃',notes:pref.memory||'',shareNew:true}];
  pref.defaultPersona='baili';
  delete pref.memory;
}
function profileById(id){
  return pref.personas.find(p=>p.id===id)||pref.personas[0];
}
function profileFor(t){
  return profileById(t.mode==='chat'?t.personaId:'baili');
}
function profilePic(t){return profileFor(t).id==='baili'?'avatar.webp':'smile.webp';}
function personaPrompt(t){
  const p=profileFor(t);
  if(t.personaId&&t.personaId!==p.id)throw Error('未找到这段对话的人设，请新建对话。');
  let text=p.id==='baili'?bailiText:'你叫'+p.name+'。\n'+p.prompt;
  text+='\n你在手机聊天模式，不能操作电脑。'+capabilityPrompt();
  const notes=t.shared===false?t.privateNotes:p.notes;
  if(notes&&notes.trim())text+='\n用户手动记录的偏好与记忆：\n'+notes;
  return text;
}
function showContext(){
  const el=$('#contextLine');
  el.hidden=!isChat();
  el.innerHTML=isChat()?`<button data-act="personas" aria-label="切换人设"><img src="${profilePic(current)}" alt=""><span>${esc(profileFor(current).name)}</span>${icon('chevron-down')}</button>
  <button data-act="memory">${icon('book-heart')}${current.shared===false?'仅此对话':'共享记忆'}</button>`:'';
}
function personas(){
  open('personas','聊天人设',`<button class="historyNew" data-act="editPersona">${icon('plus')}新建人设</button>
  ${pref.personas.map(p=>{
    const selected=isChat()&&profileFor(current).id===p.id;
    return `<div class="personRow">
      <button class="pickPerson" data-act="usePersona" data-id="${p.id}" aria-pressed="${selected}">
        <img src="${p.id==='baili'?'avatar':'smile'}.webp" alt="">
        <span><b>${esc(p.name)}</b><small>${p.id===pref.defaultPersona?'默认 · ':''}${p.shareNew?'同人设共享':'仅此对话'}</small></span>
        ${selected?icon('check'):''}
      </button>
      ${tool('editPersona','settings-2','人设设置',`data-id="${p.id}"`)}
    </div>`;
  }).join('')}
  <p>切换人设会开启新对话。原对话可在聊天记录中继续。</p>`);
}
async function usePersona(id){
  if(isChat()&&profileFor(current).id===id)return closeSheet();
  await switchTo('chat',null,true,id);
}
function editPersona(id,sourceId){
  const existing=!!id, fixed=id==='baili';
  const p=existing||sourceId?profileById(id||sourceId):null;
  const name=p?(existing?p.name:(p.name+' · 副本').slice(0,24)):'';
  const text=p?(p.id==='baili'?bailiText:p.prompt):'';
  const data=`data-id="${id||''}"`;
  open('editPersona',fixed?'白璃默认人设':existing?'编辑人设':'新建人设',`
    <label>名字<input id="personName" maxlength="24" value="${esc(name)}" placeholder="给这个人设起个名字" ${fixed?'readonly':''}></label>
    <label>人设提示词<textarea id="personText" rows="7" maxlength="8000" placeholder="性格、说话习惯、如何称呼你…" ${fixed?'readonly':''}>${esc(text)}</textarea></label>
    ${existing?`<button class="clone" data-act="duplicatePersona" ${data}>${icon('copy')}复制为自定义人设</button>`:''}
    <label class="check"><input type="checkbox" id="shareNew" ${(!p||p.shareNew)?'checked':''}>新对话默认共享此人设的记忆</label>
    <label class="check"><input type="checkbox" id="defaultRole" ${id===pref.defaultPersona?'checked disabled':''}>设为默认人设</label>
    <button class="primary" data-act="savePersona" ${data}>${icon('check')}${existing?'保存设置':'创建并使用'}</button>
    ${existing&&!fixed?`<button class="danger" data-act="removePersona" ${data}>删除人设</button>`:''}`);
}
async function savePersona(id){
  const name=$('#personName').value.trim(),prompt=$('#personText').value.trim();
  if(!name||!prompt)return toast('请填写名字和人设提示词');
  if(pref.personas.some(p=>p.id!==id&&p.name===name))return toast('已有同名人设，请换个名字');
  const p=id?profileById(id):{id:'p'+Date.now().toString(36)+Math.random().toString(36).slice(2,8),notes:''};
  if(p.id!=='baili')Object.assign(p,{name,prompt});
  p.shareNew=$('#shareNew').checked;
  if(!id)pref.personas.push(p);
  if($('#defaultRole').checked)pref.defaultPersona=p.id;
  remember();
  if(!id)return usePersona(p.id);
  controls();paint(current,true);personas();toast('已保存人设');
}
function removePersona(id){
  if(id==='baili')return;
  confirmSheet('删除人设？','将移除「'+profileById(id).name+'」的设定和共享记忆。','deletePersona',id);
}
async function deletePersona(id){
  if(!id||id==='baili')return;
  if((await dbOp('getAll')).some(t=>t.personaId===id)){
    personas();return toast('此人设还有聊天记录，请先处理相关对话。');
  }
  pref.personas=pref.personas.filter(p=>p.id!==id);
  if(pref.defaultPersona===id)pref.defaultPersona='baili';
  if(pref.lastPersona===id)pref.lastPersona='baili';
  if(cache.get(pref.chat)?.personaId===id)pref.chat=null;
  if(current.personaId===id)await switchTo('chat',null,true);
  remember();personas();
}

function memory(){
  if(!isChat())return;
  const p=profileFor(current);
  open('memory','记忆本',`
    <div class="noteChoice">
      <label><input type="radio" name="scope" value="same" id="sameNotes" ${current.shared!==false?'checked':''}><span>同人设共享</span></label>
      <label><input type="radio" name="scope" value="private" id="ownNotes" ${current.shared===false?'checked':''}><span>仅此对话</span></label>
    </div>
    <p id="noteScope"></p>
    <textarea id="notes" rows="8" maxlength="4000" placeholder="比如：怎么称呼你、最近在学什么…"></textarea>
    <label class="check"><input type="checkbox" id="noteDefault" ${p.shareNew?'checked':''}>「${esc(p.name)}」的新对话默认共享记忆</label>
    ${cta('saveMemory','check','保存记忆')}`);
  const buffer={same:p.notes||'',private:current.privateNotes||''};
  const selected=()=>$('#sameNotes').checked?'same':'private';
  const refresh=()=>{
    $('#notes').value=buffer[selected()];
    $('#noteScope').textContent=selected()==='same'
      ?'仅「'+p.name+'」开启共享的对话共用这本记忆。'
      :'只使用本对话的记忆，不读取或更新共享记忆。';
  };
  $('#notes').oninput=()=>{buffer[selected()]=$('#notes').value;};
  $('#sameNotes').onchange=$('#ownNotes').onchange=refresh;
  refresh();
}
async function saveMemory(){
  const t=current, p=profileFor(t);
  const shared=$('#sameNotes').checked, shareNew=$('#noteDefault').checked;
  const text=$('#notes').value.trim();
  const next=Object.assign({},t,{shared});
  if(!shared)next.privateNotes=text;
  if(t.messages.length||next.privateNotes||shared!==shareNew||t.shared!==shared)await dbOp('put',next);
  t.shared=shared;
  if(shared)p.notes=text;
  else t.privateNotes=text;
  p.shareNew=shareNew;
  remember();closeSheet();showContext();toast(shared?'已使用同人设共享记忆':'已切换到本对话记忆');
}
