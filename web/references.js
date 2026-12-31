'use strict';

// Only these illustrations ship with the app. Album imports stay in the local artRefs store.
const builtInRefs=[
  {id:'white',label:'白裙立绘',src:'ref-white.jpg',purpose:'日常形象、神态和白色长裙'},
  {id:'chibi',label:'Q 版',src:'baili.webp',purpose:'表情包、头像和可爱的小比例造型'},
  {id:'views',label:'三视图',src:'ref-views.jpg',purpose:'正侧背面、龙角、翼尾结构和换装'},
  {id:'hanfu',label:'古装',src:'ref-hanfu.jpg',purpose:'汉服、古风和仙侠造型'}
];
const defaultRef=p=>p?.artRef||(p?.id==='baili'?'smart':'none');
const builtinRef=id=>builtInRefs.find(r=>r.id===id);
const builtinGallery=()=>builtInRefs.map(({id,label,purpose})=>({id,label,purpose,chat:true,auto:true}));
const findRef=(p,id)=>galleryItems(p).find(r=>r.id===id);
function galleryItems(p){
  if(Array.isArray(p?.gallery))return p.gallery.map(item=>({...item}));
  // Old album pictures are private; a previously fixed drawing reference stays fixed.
  const items=builtinGallery().filter(r=>p?.id==='baili'||p?.artRef===r.id);
  for(const {id,label} of p?.artRefs||[])items.push({id,label,purpose:'',chat:false,auto:false});
  return items;
}
async function gallerySource(item){
  const built=builtinRef(item.id);
  if(built)return built.src;
  const data=(await refStore(item.id))?.data;
  if(!data?.startsWith('data:image/jpeg;base64,'))throw Error('参考图读取失败，请重新选择。');
  return data;
}
async function galleryJpeg(item){
  const src=await gallerySource(item);
  return builtinRef(item.id)?jpegPreview(src):src;
}
async function pickGalleryImage(){
  const file=await call('image',{limit:1});
  if(!file.data)return;
  const id='ref'+Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
  return {id,data:await jpegPreview(file.data)};
}

// Keep the old records until both the new pictures and the preference index are saved.
async function saveGallery(p,items,choice,viewEnabled,added,profileChanges){
  const original=galleryItems(p),owner=current,form=sheet.firstElementChild;
  const ids=new Set(items.map(x=>x.id));
  if(ids.size!==items.length||ids.size>12)throw Error('图库最多保留 12 张不同的图片。');
  const gallery=items.map(({id,label,purpose,chat,auto})=>{
    if(!builtinRef(id)&&!added.has(id)&&!original.some(x=>x.id===id))throw Error('这张图片不属于当前人设。');
    if(!label?.trim())throw Error('请填写图片名称。');
    return {id,label:label.trim(),purpose:(purpose||'').trim(),chat:chat===true,auto:auto===true};
  });
  const additions=gallery.filter(r=>added.has(r.id)).map(({id})=>({id,data:added.get(id)}));
  const removed=original.filter(r=>!builtinRef(r.id)&&!ids.has(r.id)).map(r=>r.id);
  const isNew=!pref.personas.includes(p);
  if(!profileChanges&&(isNew||profileFor(owner)!==p))throw Error('人设已更改，请重新打开图库。');
  if(additions.length)await refStore(null,additions);
  const previous={...p},previousDefault=pref.defaultPersona;
  try{
    if(!form?.isConnected||current!==owner)throw Error('已取消');
    if(profileChanges){
      const {makeDefault,...changes}=profileChanges;
      Object.assign(p,changes);
      if(makeDefault)pref.defaultPersona=p.id;
    }
    if(isNew)pref.personas.push(p);
    p.gallery=gallery;
    p.galleryView=viewEnabled;
    p.artRef=choice==='smart'||ids.has(choice)?choice:'none';
    delete p.artRefs;
    remember();
  }catch(e){
    if(isNew)pref.personas=pref.personas.filter(x=>x!==p);
    for(const k of Object.keys(p))if(!(k in previous))delete p[k];
    Object.assign(p,previous);
    pref.defaultPersona=previousDefault;
    if(additions.length)await refStore(null,[],additions.map(r=>r.id));
    throw e.message==='已取消'?e:Error('保存失败，原图库已保留，请检查手机空间。');
  }
  if(p===profileFor(current))resetGallery();
  if(removed.length)refStore(null,[],removed).catch(warn);
}

const declinesReference=text=>/(?:别|不要|不带|不用|无需|不加|不需要|禁止|不想用).{0,6}(?:参考图?|预设图|人设图|图库)|(?:纯文生图|只用文字)/.test(text);
const refWords=text=>text.replace(/[「」“”"'《》\s]/g,'');
function excludesRef(words,item){
  const name=refWords(item.label);
  if(!name)return false;
  // Match names as literal text, including user-defined labels such as “A (1)”.
  for(let i=words.indexOf(name);i>=0;i=words.indexOf(name,i+name.length)){
    if(/(?:别|不|不要|不许|不想|不需要|无需|禁止|排除)(?:再|去)?(?:使用|用|带|选用|选|看|查看|参考|照着|按照)?(?:这张|那张)?$/.test(words.slice(Math.max(0,i-12),i))||
       /^(?:这张|那张)?(?:别|不要|不用|不许)(?:用|选|看|参考|带)/.test(words.slice(i+name.length,i+name.length+8)))return true;
  }
  return false;
}
function forPortrait(p,prompt,choice='auto',request=prompt,modelChoice){
  if(choice==='none'||declinesReference(request))return;
  const words=refWords(request),items=galleryItems(p);
  const allowed=items.filter(r=>!excludesRef(words,r));
  if(choice!=='auto')return allowed.find(r=>r.id===choice);
  const selected=defaultRef(p);
  if(selected==='none')return;
  // Decide from the user's request, not a tool prompt, before attaching an album image.
  let subject=request.trim().replace(artCommand,'');
  if(p.id==='baili')subject=subject.replace(greetingName,'');
  if(subject.startsWith(p.name)&&/^(?:[，,、！!：:\s]|帮我|给我|请|画一|画个|画张)/.test(subject.slice(p.name.length)))
    subject=subject.slice(p.name.length);
  const portrait=subject.includes(p.name)||(p.id==='baili'&&/白璃|大肥龙|璃璃|小璃|龙龙|白龙娘/.test(subject))
    ||/自画像|自拍|你自己|(?:画|绘制|生成|来一张|看看).{0,12}你(?:[的在穿坐站和与吧呀啦。！，,！!？?]|$)|\bself[- ]?portrait\b/i.test(subject);
  if(/(?:不要|别|不用|没有)(?:画|带|加上)?(?:人物|角色|你自己|白璃|龙龙)/.test(subject))return;
  const candidates=allowed.filter(r=>r.auto);
  const explicit=candidates.find(r=>['参考','用','选','照着','按照'].some(v=>words.includes(v+refWords(r.label))));
  if(explicit)return explicit;
  if(!portrait)return;
  if(selected!=='smart')return allowed.find(r=>r.id===selected);
  if(modelChoice!=null){
    if(modelChoice==='none'||items.some(r=>r.id===modelChoice&&!allowed.includes(r)))return;
    const chosen=candidates.find(r=>r.id===modelChoice&&r.chat&&p.galleryView!==false);
    if(!chosen)throw Error('所选人设图不可用，请在「画图」中重新选择。');
    return chosen;
  }
  const text=request+' '+prompt;
  const suggested=/Q\s*版|表情包|大头贴|chibi/i.test(text)?'chibi':
    /古装|汉服|古风|仙侠/.test(text)?'hanfu':/三视图|背面|背影|翼尾|翅膀|龙翼|设定图|换装|换衣/.test(text)?'views':'white';
  return candidates.find(r=>!builtinRef(r.id)&&request.includes(r.label))||
    candidates.find(r=>r.id===suggested)||candidates.find(r=>r.id==='white')||candidates[0];
}

function refStore(readId,add=[],remove=[]){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('artRefs',readId?'readonly':'readwrite');
    const store=tx.objectStore('artRefs');
    const read=readId?store.get(readId):null;
    for(const item of add)store.add(item);
    for(const id of remove)store.delete(id);
    tx.oncomplete=()=>resolve(read?.result);
    tx.onabort=()=>reject(Error('参考图读写失败，请检查手机存储空间。'));
  });
}

async function jpegPreview(src){
  const img=new Image();
  img.src=src;
  await img.decode();
  const scale=Math.min(1,1536/Math.max(img.naturalWidth,img.naturalHeight));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,0,0,canvas.width,canvas.height);
  for(const quality of [.92,.83,.70,.55]){
    const data=canvas.toDataURL('image/jpeg',quality);
    if(data.startsWith('data:image/jpeg;base64,')&&data.length<=1350000)return data;
  }
  throw Error('参考图过大，请换一张图片。');
}

async function drawingPayload(t,drawing){
  if(!drawing.refId)return drawing;
  const p=profileFor(t),ref=findRef(p,drawing.refId);
  if(!ref||t.personaId&&p.id!==t.personaId)throw Error('参考图已移除，请重新选择。');
  const data=await galleryJpeg(ref);
  const guide=ref.id==='chibi'?'保留参考图的 Q 版比例。':'';
  return {...drawing,referenceData:data,prompt:drawing.prompt+'\n以参考图中的角色外貌和辨识特征为准。'+guide+
    '按本次描述创作一幅新画，动作、服装和场景以本次要求为准。不要照搬参考图的排版、文字或多视角。'};
}

function referencePicker(root,p,editing,initial,changed){
  const items=galleryItems(p);
  const added=new Map();
  const buttons=[{id:'none',label:'不用',icon:'x'}];
  if(!editing)buttons.unshift({id:'auto',label:'按人设',icon:'sparkles'});
  else buttons.unshift({id:'smart',label:'智能',icon:'sparkles'});
  const state={choice:initial,items,added,busy:false};
  root.refs=state;
  function paintList(){
    const choices=[...buttons,...items];
    if(!choices.some(r=>r.id===state.choice))state.choice='none';
    const pick=items.find(x=>x.id===state.choice);
    root.innerHTML='<div class="refHead"><b>'+(editing?'生图参考图':'本次参考图')+'</b><span></span></div>'+
      '<div class="refGrid">'+choices.map(r=>
        '<button type="button" data-ref="'+esc(r.id)+'" aria-pressed="'+(state.choice===r.id)+'">'+
          (r.icon?'<i>'+icon(r.icon)+'</i>':'<img alt="">')+
          '<span>'+esc(r.label)+'</span></button>').join('')+'</div>'+
      (editing?'<div class="refActions"><button type="button" class="refAdd" '+(items.length>=12?'disabled':'')+'>'+
        icon('image-plus')+'从相册添加 · '+items.length+'/12</button>'+
        (pick?'<button type="button" class="refRemove">移除选中图</button>':'')+'</div>':'')+
      '<p class="refHelp"></p>';
    for(const r of items){
      const img=root.querySelector('[data-ref="'+r.id+'"] img');
      if(added.has(r.id))img.src=added.get(r.id);
      else gallerySource(r).then(src=>{img.src=src;}).catch(()=>{img.alt='已丢失';});
    }
    if(editing){
      root.querySelector('.refHead span').textContent=choices.find(r=>r.id===state.choice).label;
      root.querySelector('.refHelp').textContent=(state.choice==='none'?'画图时不自动带图。':
        (state.choice==='smart'?'智能选择已允许的生图参考。':'画到这个角色时会把选中图发给生图服务。'))+
        '换图、改用途和设置聊天权限，请在当前人设的「设置 → 人设图库」中操作。';
    }else changed();
  }
  root.onclick=async e=>{
    const btn=e.target.closest('button');
    if(!btn||state.busy)return;
    if(btn.dataset.ref)state.choice=btn.dataset.ref;
    else if(btn.matches('.refRemove')){
      const i=items.findIndex(x=>x.id===state.choice);
      if(i<0)return;
      added.delete(state.choice);
      items.splice(i,1);
      state.choice='none';
    }else if(btn.matches('.refAdd')){
      if(items.length>=12)return;
      state.busy=true;
      btn.disabled=true;
      try{
        const picked=await pickGalleryImage();
        if(!root.isConnected||!picked)return;
        const {id,data}=picked;
        const label=Array.from({length:12},(_,i)=>'相册 '+(i+1)).find(s=>!items.some(r=>r.label===s));
        items.push({id,label,purpose:'',chat:false,auto:false});
        added.set(id,data);
        state.choice=id;
      }catch(err){
        if(err.message!=='已取消')warn(err);
        return;
      }finally{state.busy=false;btn.disabled=false;}
    }else return;
    paintList();
  };
  paintList();
}

