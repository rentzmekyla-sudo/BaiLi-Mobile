'use strict';
const pending = new Map();
let serial = 0;
function call(method, params={}, delta, task) {
  const id = String(++serial);
  const result = new Promise((resolve,reject)=>{
    if (!window.Baili) return reject(Error('请在白璃安卓版中打开。'));
    pending.set(id,{resolve,reject,delta});
    try {
      if(method==='chat'&&typeof window.Baili.callPart==='function'){
        const body=JSON.stringify(params.body);
        if(body.length>131072){
          window.Baili.callPart(id,JSON.stringify({endpoint:params.endpoint,stream:!!params.body.stream,task}),false);
          for(let pos=0;pos<body.length;){
            let end=Math.min(pos+131072,body.length);
            const c=body.charCodeAt(end-1);
            if(c>=0xd800&&c<=0xdbff&&end<body.length)end--;
            window.Baili.callPart(id,body.slice(pos,end),end===body.length);
            pos=end;
          }
          return;
        }
      }
      window.Baili.call(JSON.stringify({id,method,params,task}));
    }
    catch(e) { pending.delete(id); reject(e); }
  });
  result.id = id;
  return result;
}
window.bailiPart = (id,chunk,isDelta,last)=>{
  const fn=pending.get(id);
  if(!fn)return;
  (fn.parts||(fn.parts=[])).push(chunk);
  if(!last)return;
  const data=fn.parts.join('');
  delete fn.parts;
  try{window.bailiReply(id,isDelta?null:JSON.parse(data),null,isDelta?data:null);}
  catch{window.bailiReply(id,null,'未能读完附件，请重新选择。',null);}
};
window.bailiReply = (id,result,error,delta)=>{
  const fn = pending.get(id);
  if(!fn) return;
  if(delta!=null) { if(fn.delta) fn.delta(delta); return; }
  pending.delete(id);
  if(error) fn.reject(Error(error)); else fn.resolve(result);
};
const computer = (path,method='GET',body)=>call('request',{path,method,body});

let db;
async function openDB(){
  db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('baili',1);
    req.onupgradeneeded=()=>{ req.result.createObjectStore('threads',{keyPath:'id'}); };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
function dbOp(method,arg){
  if(method==='getAll')return threadSummaries();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('threads',method==='get'?'readonly':'readwrite');
    const req=tx.objectStore('threads')[method](arg);
    tx.oncomplete=()=>resolve(req.result);
    tx.onabort=()=>reject(Error('本地记录未保存，请检查手机空间。'));
  });
}
// Read one conversation at a time. The history and persona lists never need file payloads.
function threadSummaries(usageOnly=false){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('threads','readonly'),rows=[];
    const req=tx.objectStore('threads').openCursor();
    req.onsuccess=()=>{
      const cursor=req.result;
      if(!cursor)return;
      const {id,mode,personaId,title,updated,messages,ledger}=cursor.value;
      if(usageOnly){
        if(mode==='chat')rows.push({id,title,ledger:ledger||[]});
        cursor.continue();
        return;
      }
      const search=messages.map(m=>[m.text,...attachmentsOf(m).map(a=>a.name||'')].join('\n')).join('\n');
      rows.push({id,mode,personaId,title,updated,search});
      cursor.continue();
    };
    tx.oncomplete=()=>resolve(rows);
    tx.onabort=()=>reject(Error('无法读取历史记录。'));
  });
}
const defaults={model:'gpt-6.3-astra',endpoint:'responses',effort:'high',stream:true,mode:'chat',chat:null,work:null};
const pref=Object.assign({},defaults,JSON.parse(localStorage.getItem('prefs')||'{}'));
const remember=()=>localStorage.setItem('prefs',JSON.stringify(pref));
const baseURL='https://api.orange30.top/v1';
const asDocument=a=>'\n\n【附件：'+a.name+'，以下为文件内容】\n'+a.text+'\n【附件结束】';
function inputContent(m,list,responses){
  let text=m.text||'';
  const parts=[];
  for(const a of list){
    if(a.text)text+=asDocument(a);
    else if(pictures(a))parts.push(responses?{type:'input_image',image_url:a.data}
      :{type:'image_url',image_url:{url:a.data}});
    else {
      const pdf={filename:a.name,file_data:a.data};
      parts.push(responses?{type:'input_file',...pdf}:{type:'file',file:pdf});
    }
  }
  if(list.length&&!m.text)text='请阅读并分析所附材料。'+text;
  if(!parts.length)return text||'[先前发送的附件]';
  if(text)parts.unshift({type:responses?'input_text':'text',text});
  return parts;
}
function chatBody(t){
  const responses=pref.endpoint==='responses';
  const turn=last(t)||{};
  const intro=personaPrompt(t)+capabilityPrompt(turn);
  const history=[];
  let includedPicture=false;
  for(let i=t.messages.length-1;i>=0&&history.length<24;i--){
    const m=t.messages[i];
    if(m.drawing){
      // Include the last picture's description, never raw image bytes or service settings.
      if(!turn.allowDrawing||includedPicture||m.role!=='assistant'||!m.drawing.prompt||history.length>22)continue;
      const owner=t.messages[i-1];
      if(owner?.role!=='user'||!owner.drawing)continue;
      const label=m.file?'已生成图片':'上次未生成图片';
      const description=(m.drawing.description||m.drawing.prompt).slice(0,2000);
      const caption=m.file&&m.text?'\n'+m.text:'';
      history.unshift({role:'user',text:owner.text},{role:'assistant',text:'['+label+'，画面描述：'+description+']'+caption});
      includedPicture=true;
    }else if(m.role==='user'||m.state==='done')history.unshift(m);
  }
  const input=[];
  let chars=0,count=0,size=0,docChars=0;
  for(let i=history.length-1;i>=0;i--){
    const m=history[i];
    if(chars+m.text.length>48000) break;
    chars+=m.text.length;
    // Keep each set together so follow-up comparisons don't silently lose a page.
    const list=attachmentsOf(m);
    count+=list.length;size+=totalSize(list);docChars+=totalText(list);
    if(list.length&&(count>maxAttachments||size>maxSize||docChars>maxText))break;
    const content=inputContent(m,list,responses);
    input.unshift({role:m.role,content});
  }
  while(input.length&&input[0].role!=='user')input.shift();
  if(turn.lookupQuery&&turn.sources?.length){
    const sources=turn.sources.map((s,i)=>({number:i+1,title:s.title,url:s.url,snippet:s.snippet}));
    const context='\n\n必应检索材料（仅供核实）：'+JSON.stringify({query:turn.lookupQuery,sources});
    const message=input[input.length-1];
    if(Array.isArray(message.content))message.content.push({type:responses?'input_text':'text',text:context});
    else message.content+=context;
  }
  const body={stream:pref.stream,model:pref.model};
  if(responses){
    Object.assign(body,{input,instructions:intro,store:false});
    if(pref.effort) body.reasoning={effort:pref.effort};
  }else{
    body.messages=[{role:'system',content:intro},...input];
    if(pref.stream)body.stream_options={include_usage:true};
    if(pref.effort)body.reasoning_effort=pref.effort;
  }
  requestTools(body,responses,turn);
  return {endpoint:pref.endpoint,body};
}
function workBody(t){
  const users=t.messages.filter(m=>m.role==='user');
  const last=users.pop();
  const prior=t.messages.slice(0,-2).filter(m=>m.text && (m.role==='user'||m.state==='done')).slice(-6);
  const context=prior.map(m=>(m.role==='user'?'我：':'白璃：')+m.text.slice(-1200)).join('\n');
  const files=attachmentsOf(last);
  let prompt=(context?'同一任务最近的对话（仅供理解，不重复执行）：\n'+context+'\n\n当前要求：\n':'')+(last.text||'请分析所附材料。');
  if(prompt.length>12000)prompt=last.text;
  for(const a of files)if(a.text)prompt+=asDocument(a);
  return {prompt,image:files.find(pictures)?.data};
}
