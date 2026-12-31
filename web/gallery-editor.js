'use strict';

// One edit session lives in the sheet. Removing the sheet discards all staged changes.
function gallerySheet(){
  if(!isChat())return;
  const t=current,p=profileFor(t);
  if(t.personaId!==p.id)return toast('没有找到这段对话的人设。');
  const items=galleryItems(p),added=new Map(),presets=builtinGallery();
  let choice=defaultRef(p),view=p.galleryView!==false;
  let editing,index,photo,changed=false,busy=false,scroll=0;
  open('gallery','人设图库','<div class="galleryEditor"></div>');
  const root=sheet.querySelector('.galleryEditor');
  const here=()=>root.isConnected&&t===current&&p===profileFor(t);
  const field=id=>root.querySelector('#gallery'+id);
  const host=reviewHost();
  const max=12;

  async function showImage(img,item,data){
    const missing=()=>{img.alt='图片不可用';img.classList.add('missing');};
    img.onerror=missing;
    try{
      const src=data||await gallerySource(item);
      if(!img.isConnected)return;
      if(src)img.src=src;
      else missing();
    }catch{missing();}
  }
  function uniqueName(base){
    if(!items.some(x=>x.label===base))return base;
    let n=2;
    while(items.some(x=>x.label===base+' '+n))n++;
    return base+' '+n;
  }
  function updateList(){
    const tags=root.querySelectorAll('.galleryCard small');
    for(const [i,item] of items.entries()){
      const tag=tags[i];
      const draw=choice===item.id?'固定参考':item.auto?'智能生图':'';
      tag.textContent=[view&&item.chat?'聊天查看':'',draw].filter(Boolean).join(' · ')||'仅手选';
    }
    field('Note').textContent=view?
      '聊天只提供获准图片的名称和用途。按需看图会向'+(host?' '+host+' ':'聊天服务')+'多发一次请求，可能计费。':
      '聊天模型无法查看图库。画图时仍可使用生图参考。';
  }
  function list(){
    editing=null;
    photo=null;
    const full=items.length>=max;
    const missing=presets.filter(r=>!items.some(x=>x.id===r.id));
    root.innerHTML=`<div class="galleryBody">
      <div class="galleryOwner">
        <b>${esc(p.name)}</b><small>${items.length} / ${max}</small>
        <button data-gallery="add" ${full?'disabled':''}>${icon('image-plus')}从相册添加</button>
      </div>
      ${items.length?`<div class="galleryCards">${items.map(r=>
        `<button class="galleryCard" data-gallery="edit" data-id="${esc(r.id)}">
          <img alt=""><b>${esc(r.label)}${icon('pencil')}</b>
          <span>${esc(r.purpose||'点此添加用途')}</span><small></small>
        </button>`).join('')}</div>`:
        `<div class="galleryEmpty">${icon('images')}还没有人设图<br>从相册添加，或选用下方内置图。</div>`}
      ${missing.length?`<div class="galleryRestore"><b>${p.id==='baili'?'恢复内置图':'添加内置图'}</b>
        <div>${missing.map(r=>`<button data-gallery="restore" data-id="${esc(r.id)}" ${full?'disabled':''}>
          ${icon('plus')}${esc(r.label)}</button>`).join('')}</div></div>`:''}
      <div class="galleryPreferences">
        <label class="gallerySwitch">允许按需查看<input id="galleryView" type="checkbox" ${view?'checked':''}></label>
        <p id="galleryNote"></p>
        <label class="galleryChoice">默认生图参考<select id="galleryDefault">
          <option value="smart">智能选图</option><option value="none">不用</option>
          ${items.map(r=>`<option value="${esc(r.id)}">${esc(r.label)}</option>`).join('')}
        </select></label>
        <p>固定参考优先。画图时，选中的图会发给生图服务。</p>
      </div>
    </div>
    <div class="galleryFoot"><button class="primary" data-gallery="save">${icon('check')}保存图库</button></div>`;
    const images=root.querySelectorAll('.galleryCard img');
    items.forEach((r,i)=>showImage(images[i],r,added.get(r.id)));
    field('Default').value=choice;
    field('Default').onchange=e=>{choice=e.target.value;changed=true;updateList();};
    field('View').onchange=e=>{view=e.target.checked;changed=true;updateList();};
    updateList();
    root.querySelector('.galleryBody').scrollTop=scroll;
  }
  function detail(){
    const preset=presets.some(r=>r.id===editing.id);
    root.innerHTML=`<div class="galleryBody">
      <button class="galleryPreview" data-gallery="zoom" aria-label="查看大图" aria-expanded="false">
        <span class="galleryViewport"><img alt=""></span><span class="galleryZoom">${icon('eye')}查看大图</span>
      </button>
      <div class="galleryPhotoActions">
        <button data-gallery="replace">${icon('image-up')}更换图片</button>
        ${index>=0?`<button data-gallery="remove">${icon('trash')}移除</button>`:''}
      </div>
      <div class="galleryConfirm" hidden>
        <span>从当前人设移除这张图？${preset?'保存后仍可恢复内置图。':'保存后将移除本地副本。'}</span>
        <button data-gallery="keep">取消</button><button data-gallery="confirmRemove">确认移除</button>
      </div>
      <label>图片名称<input id="galleryLabel" maxlength="24" value="${esc(editing.label)}" placeholder="例如：冬日大衣"></label>
      <label>用途<textarea id="galleryPurpose" maxlength="80" rows="2" placeholder="例如：下雪、旅行时参考这套衣服">${esc(editing.purpose||'')}</textarea></label>
      <div class="galleryPreferences">
        <label class="gallerySwitch">允许聊天查看<input id="galleryChat" type="checkbox" ${editing.chat?'checked':''}></label>
        <p>${view?'聊天模型能读到名称和用途，需要时可查看这张图。':'按需查看已关闭，开启后此权限才生效。'}</p>
        <label class="gallerySwitch">智能生图选用<input id="galleryAuto" type="checkbox" ${editing.auto?'checked':''}></label>
        <p>关闭后，仍可手动选用或设为固定参考。</p>
      </div>
      <button class="galleryUse" data-gallery="use">${icon('plus')}放入聊天输入框</button>
    </div>
    <div class="galleryFoot">
      <button data-gallery="back">取消</button>
      <button class="primary" data-gallery="done">${icon('check')}完成编辑</button>
    </div>`;
    showImage(root.querySelector('.galleryPreview img'),editing,photo||added.get(editing.id));
    const use=root.querySelector('[data-gallery=use]');
    use.hidden=!!(changed||photo||!view||!editing.chat);
    root.querySelector('.galleryBody').oninput=()=>{use.hidden=true;};
  }
  function readDetail(){
    editing.label=field('Label').value.trim();
    editing.purpose=field('Purpose').value.trim();
    editing.chat=field('Chat').checked;
    editing.auto=field('Auto').checked;
  }
  function commitDetail(remove){
    if(!remove){
      readDetail();
      if(!editing.label){
        field('Label').focus();
        return toast('请填写图片名称');
      }
      if(items.some((x,i)=>i!==index&&x.label===editing.label)){
        field('Label').focus();
        return toast('图片名称已存在，请换一个');
      }
      if(photo)added.set(editing.id,photo);
    }
    if(index>=0){
      const old=items[index].id;
      if(remove||old!==editing.id){
        added.delete(old);
        if(choice===old)choice='none';
      }
      if(remove)items.splice(index,1);
      else items[index]=editing;
    }else items.push(editing);
    changed=true;
    list();
  }
  async function imageAction(replace){
    const picked=await pickGalleryImage();
    if(!here()||!picked)return;
    if(replace)readDetail();
    else{
      index=-1;
      editing={label:uniqueName('相册图'),purpose:''};
    }
    photo=picked.data;
    Object.assign(editing,{id:picked.id,chat:false,auto:false});
    detail();
  }
  async function handleAction(action,id){
    if(!editing)scroll=root.querySelector('.galleryBody').scrollTop;
    switch(action){
      case 'edit':{
        index=items.findIndex(r=>r.id===id);
        if(index<0)return;
        editing={...items[index]};
        return detail();
      }
      case 'zoom':{
        const big=root.querySelector('.galleryPreview');
        const enlarged=big.classList.toggle('expanded');
        const viewport=big.querySelector('.galleryViewport');
        const wide=enlarged&&viewport.scrollWidth>viewport.clientWidth;
        big.querySelector('.galleryZoom').innerHTML=icon(enlarged?'x':'eye')+(wide?'左右滑动 · 收起':enlarged?'收起':'查看大图');
        big.setAttribute('aria-expanded',String(enlarged));
        big.setAttribute('aria-label',enlarged?'收起大图':'查看大图');
        big.scrollIntoView({block:'nearest'});
        return;
      }
      case 'restore':{
        const item=presets.find(r=>r.id===id);
        if(!item||items.length>=max||items.some(r=>r.id===id))return;
        items.push({...item,label:uniqueName(item.label)});
        changed=true;
        return list();
      }
      case 'add':if(items.length<max)return imageAction(false);return;
      case 'replace':return imageAction(true);
      case 'remove':
        root.querySelector('.galleryConfirm').hidden=false;
        root.querySelector('.galleryPhotoActions').hidden=true;
        return;
      case 'keep':
        root.querySelector('.galleryConfirm').hidden=true;
        root.querySelector('.galleryPhotoActions').hidden=false;
        return;
      case 'confirmRemove':return commitDetail(true);
      case 'back':return list();
      case 'done':return commitDetail(false);
      case 'use':return selectGalleryForChat(editing.id);
      case 'save':
        await saveGallery(p,items,choice,view,added);
        if(!here())return;
        closeSheet();
        controls();paint(current,true);
        toast('已保存人设图库');
    }
  }
  root.onclick=async e=>{
    const button=e.target.closest('[data-gallery]');
    if(!button||busy||!here())return;
    busy=true;
    button.disabled=true;
    try{await handleAction(button.dataset.gallery,button.dataset.id);}
    catch(err){if(here())warn(err);}
    finally{busy=false;button.disabled=false;}
  };
  list();
}
