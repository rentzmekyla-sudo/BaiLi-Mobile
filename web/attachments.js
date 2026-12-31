'use strict';

const unsent=new WeakMap(),loadingAttachment=new WeakSet();
const maxAttachments=20,maxSize=20*1024*1024,maxText=180000;
const pictures=a=>a.data?.startsWith('data:image/');
const attachmentsOf=m=>m.attachments||(m.image?[{data:m.image}]:[]);
const itemSize=a=>a.size||Math.ceil((a.data?.length||0)*.75);
const totalSize=list=>list.reduce((n,a)=>n+itemSize(a),0);
const totalText=list=>list.reduce((n,a)=>n+(a.text?.length||0),0);
function attachmentDraft(t){
  if(!unsent.has(t)){
    unsent.set(t,t.image?[{data:t.image}]:[]);
    delete t.image;
  }
  return unsent.get(t);
}
const hasAttachments=t=>attachmentDraft(t).length>0;
const bytesText=n=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';

function documentLabel(a){
  return bytesText(itemSize(a))+' · '+(a.text?a.text.length.toLocaleString()+' 字':a.pages?a.pages+' 页':'PDF');
}
function docButton(a,j,i=''){
  return `<button class="docButton" data-act="previewDocument" data-i="${i}" data-j="${j}" title="${esc(a.name)}">
    ${icon('file-text')}<span>${esc(a.name)}<small>${documentLabel(a)}</small></span></button>`;
}
function renderAttachments(){
  const list=attachmentDraft(current),busy=loadingAttachment.has(current);
  $('#attach').disabled=busy;
  $('#attachment').innerHTML=busy?`<div class="pulse">${icon('loader-circle')}正在读取附件…</div>`:!list.length?'':`
    <div class="attachmentStrip">${list.map((a,j)=>`<div class="attachmentItem">
      ${pictures(a)?photo(a.data,'thumb'):docButton(a,j)}
      ${tool(pictures(a)?'remove':'removeDocument','x',pictures(a)?'移除图片':'移除文件',`data-j="${j}"`)}
    </div>`).join('')}</div>
    ${list.length>1?`<div class="attachmentCount">${list.length} 项 · ${bytesText(totalSize(list))}<button data-act="clearAttachments">全部移除</button></div>`:''}`;
}
function messageAttachments(m,i){
  const list=attachmentsOf(m);
  if(list.length===0)return '';
  if(list.length===1&&pictures(list[0]))return photo(list[0].data);
  return `<div class="sentItems">${list.map((a,j)=>pictures(a)?photo(a.data,'thumb'):docButton(a,j,i)).join('')}</div>`;
}
function previewDocument(i,j){
  const a=(i===''?attachmentDraft(current):attachmentsOf(current.messages[i]))[j];
  open('docPreview','文件预览',`<b>${esc(a.name)}</b><p>${documentLabel(a)}</p>${
    a.text?`<pre>${esc(a.text)}</pre>`:a.preview?photo(a.preview,'preview')+'<p>PDF 第 1 页</p>':'<p>PDF 原文件 · 暂无预览</p>'}`);
}

function attachmentSheet(){
  const list=attachmentDraft(current);
  const choice=(act,symbol,label,disabled=false)=>`<button data-act="${act}" ${disabled?'disabled':''}>
    <span>${icon(symbol)}</span>${label}</button>`;
  const full=!isChat()&&list.some(pictures);
  open('attach',isChat()?'添加':'添加附件',`<div class="pickGrid${isChat()?' withStickers':''}">
    ${choice('camera','camera','拍照',full)}
    ${choice('image','images','相册',full)}
    ${choice('document','folder-open','文件')}
    ${isChat()?choice('stickers','smile','表情包'):''}
  </div><p>${isChat()?'照片、PDF、Word、Excel、PPT、文本和代码':'1 张照片，文档提取文字发送 · PDF 请用聊天模式'}</p>
    <small>${list.length} / 20 项 · 合计 20 MB 以内 · 单个文档 ≤ 6 MB</small>`);
}

function validateAttachment(t,list,a){
  if(a.error)return a.error;
  if(list.length>=maxAttachments)return '每条消息最多添加 20 项';
  if(!pictures(a)&&!a.text&&!(a.name&&a.data?.startsWith('data:application/pdf;base64,')))return '无法读取内容';
  if(!pictures(a)&&itemSize(a)>6*1024*1024)return '单个文档不能超过 6 MB';
  if(totalSize(list)+itemSize(a)>maxSize)return '合计超过 20 MB，请分批发送';
  if(t.mode==='work'){
    if(!pictures(a)&&!a.text)return '请在聊天中发送 PDF';
    if(pictures(a)&&list.some(pictures))return '电脑每个任务只接收一张图片';
  }
  if(totalText(list)+(a.text?.length||0)>(t.mode==='work'?100000:maxText))
    return '附件文字过多，请拆分发送';
}

async function pickAttachment(method){
  const t=current,list=attachmentDraft(t);
  if(loadingAttachment.has(t))return;
  if(list.length>=maxAttachments)return toast('每条消息最多 20 项，请移除附件或分批发送');
  const errors=[];
  const add=a=>{
    const error=validateAttachment(t,list,a);
    if(error)errors.push((a.name?a.name+'：':pictures(a)?'第 '+(list.length+errors.length+1)+' 项：':'')+error);
    else list.push(a);
  };
  loadingAttachment.add(t);
  closeSheet();syncDraft();
  try{
    const limit=t.mode==='work'&&method==='image'?1:maxAttachments-list.length;
    const result=await call(method,{limit},data=>{
      try{add(JSON.parse(data));}catch{errors.push('有一项读取失败');}
    });
    if(!result.batch)add(result);
  }catch(e){
    if(e.message!=='已取消')errors.push(e.message);
  }finally{
    loadingAttachment.delete(t);
    if(t===current){
      syncDraft();
      const strip=$('.attachmentStrip');
      if(strip)strip.scrollLeft=strip.scrollWidth;
      if(errors.length===1)toast(errors[0]);
      else if(errors.length)open('attachmentError','部分附件未添加',errors.map(s=>'<p>'+esc(s)+'</p>').join(''));
    }
  }
}
