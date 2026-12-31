'use strict';

// A backup never opens Vault, queries a service, or replays a chat task.
const backup=(()=>{
  const journalKey='pendingRestore',enc=new TextEncoder();
  const bridge=(action,params={})=>call('backup',{action,...params});
  const slotName=()=>pref.backupSlot||'baili';
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const storageError=()=>Error('无法写入恢复区，请检查手机剩余空间。');
  const counts=['threads','personas','memories','images','attachments','refs','messages','receipts'];
  let inspected,prepared,cleanup;
  function require(ok){
    if(!ok)throw Error('备份中的记录、数量或图片关联不完整，请重新选择。');
  }
  function access(database,store,method,value){
    return new Promise((resolve,reject)=>{
      const tx=database.transaction(store,method==='add'?'readwrite':'readonly');
      const table=tx.objectStore(store);
      const op=value===undefined?table[method]():table[method](value);
      tx.oncomplete=()=>resolve(op.result);
      tx.onabort=()=>reject(storageError());
    });
  }
  function removeSlot(slot){
    if(!/^baili-[a-f0-9]{32}$/.test(slot)||slot===slotName())throw Error('无法安全清理恢复区。');
    return new Promise((resolve,reject)=>{
      const req=indexedDB.deleteDatabase(slot);
      req.onsuccess=()=>resolve();
      req.onerror=req.onblocked=()=>reject(Error('恢复区仍在使用，请重新启动白璃。'));
    });
  }
  async function idle(){
    if(cleanup)await cleanup;
    if(active.size||sending||[...cache.values()].some(t=>loadingAttachment.has(t)))
      throw Error('请等聊天、绘画和附件处理完成后再试。');
    if(localStorage.getItem(journalKey))throw Error('上次恢复尚未结束，请重新打开白璃。');
    await bridge('idle');
  }
  async function requireBlank(){
    await idle();
    const p=pref.personas[0];
    // Service credentials and pairing are local. Only untouched application data may be replaced.
    const changed=pref.personas.length!==1||p.id!=='baili'||p.name!=='白璃'||p.notes||p.memories?.length||
      p.shareNew!==true||p.galleryView===false||defaultRef(p)!=='smart'||!same(galleryItems(p),builtinGallery())||
      pref.defaultPersona!=='baili'||pref.artReview!=='manual'||pref.artStyle.preset!=='soft'||pref.artStyle.custom||
      stickerMode()!=='natural'||pref.autoSearch===false||pref.chatDraw===false||pref.memorySuggestions===false||
      pref.lookupMode==='bing'||pref.ledgerRates||pref.drawing.profile!=='default'||pref.backupSlot;
    if(changed||await access(db,'threads','count')||await access(db,'artRefs','count'))
      throw Error('本机已有资料或定制设置。为保护原有内容，只能在空白的白璃上恢复。');
    if([...cache.values()].some(t=>t.messages.length||t.privateNotes||t.privateMemories?.length||
       hasAttachments(t)||stickerDrafts.has(t)||drafts.get(t.id)?.trim())||draft.value.trim()||drawingDrafts.size)
      throw Error('本机还有对话或草稿，请先妥善保存。');
  }
  function album(prefs){
    return prefs.personas.flatMap(p=>galleryItems(p).filter(item=>!builtinRef(item.id)));
  }
  function baseStats(prefs){
    return {personas:prefs.personas.length,threads:0,images:0,attachments:0,refs:album(prefs).length,
      memories:prefs.personas.reduce((n,p)=>n+p.memories.length+(p.notes?1:0),0),messages:0,receipts:0};
  }
  function countThread(stats,t){
    stats.threads++;
    stats.messages+=t.messages.length;
    stats.receipts+=t.ledger?.length||0;
    stats.memories+=t.privateMemories.length+(t.privateNotes?1:0);
    for(const m of t.messages){
      stats.attachments+=attachmentsOf(m).length;
      if(m.file)stats.images++;
    }
  }
  async function saveJson(name,json){
    let offset=0;
    for(let pos=0;pos<json.length;){
      const end=textEnd(json,pos,98304);
      const result=await bridge('append',{name,offset,text:json.slice(pos,end)});
      require(result.offset>offset);
      offset=result.offset;
      pos=end;
    }
    return offset;
  }
  async function readJson(name,length){
    const parts=[];
    let size=0;
    for(;;){
      const {done,text}=await bridge('read',{name});
      if(done)break;
      require(typeof text==='string'&&text.length&&(size+=enc.encode(text).length)<=length);
      parts.push(text);
    }
    require(size===length);
    try{return JSON.parse(parts.join(''));}
    catch{throw Error('备份中的文字资料损坏，无法读取。');}
  }

  // In both passes only the current conversation or reference is held in memory.
  async function snapshot({full,ledger},progress,write,created){
    await idle();
    const missingRefs=new Set(),files=new Map(),examples=[],ids=[];
    let bytes=0,missing=0,omitted=0;
    function skip(label,lost){
      if(lost)missing++;else omitted++;
      if(examples.length<3)examples.push(label.slice(0,48));
    }
    async function entry(name,value){
      const json=JSON.stringify(value);
      bytes+=write?await saveJson(name,json):enc.encode(json).length;
    }
    if(write)await bridge('begin');
    const refs=album(pref);
    let kept=0;
    for(const item of refs){
      if(!full){skip('相册图 · '+item.label,false);continue;}
      const source=await refStore(item.id);
      if(!source){
        missingRefs.add(item.id);
        skip('相册图 · '+item.label,true);
      }else await entry('r'+(kept++)+'.json',backupSchema.reference(source));
    }
    const settings=backupSchema.preferences(pref,{full,missingRefs});
    const stats=baseStats(settings);
    const keys=await access(db,'threads','getAllKeys');
    for(const [i,key] of keys.entries()){
      progress((write?'正在保存对话 ':'正在统计对话 ')+(i+1)+' / '+keys.length);
      const stored=await access(db,'threads','get',key);
      if(stored?.mode==='work')continue;
      require(stored?.mode==='chat');
      const t=ensureMessageIds(stored)?await dbOp('get',key):stored;
      const names=[];
      for(const m of t.messages){
        if(m.file){
          if(full)names.push(m.file);
          else skip('成图 · '+(t.title||'未命名对话'),false);
        }
        if(m.omittedFile)skip('此前已省略成图',false);
        omitted+=m.omittedAttachments||0;
        if(!full)for(const a of attachmentsOf(m))if(a.text==null)skip(a.name||'照片',false);
      }
      for(let pos=0;pos<names.length;pos+=256){
        const batch=names.slice(pos,pos+256);
        const sizes=await bridge('sizes',{files:batch});
        for(const file of batch){
          require(isDrawingFile(file)&&!files.has(file));
          if(!sizes[file]){skip('成图 · '+(t.title||'未命名对话'),true);continue;}
          const name='g'+files.size+file.slice(file.lastIndexOf('.'));
          bytes+=sizes[file];
          files.set(file,name);
          if(write)await bridge('copy',{name,file});
        }
      }
      const value=backupSchema.thread(t,{full,ledger,files,personas:settings.personas});
      await entry('t'+ids.length+'.json',value);
      ids.push(value.id);
      countThread(stats,value);
    }
    require(files.size===stats.images&&kept===stats.refs);
    const summary={...stats,full,ledger,created,missing,omitted,examples};
    const manifest={version:1,app:'1.7.0-preview5.5',summary,settings,ids};
    await entry('manifest.json',manifest);
    const entries=ids.length+files.size+kept+1;
    const estimate=bytes+entries*72+Math.ceil(bytes/262144)*16+96;
    if(write&&(entries>16384||bytes>1073741824))throw Error('备份超过大小或文件数量限制，请尝试精简备份。');
    return {...summary,bytes:estimate};
  }
  async function inspect(options,progress){
    inspected=null;
    const s=await snapshot(options,progress,false,Date.now());
    inspected=s;
    return s;
  }
  async function exportFile(options,password,progress){
    if(!inspected)throw Error('请重新统计备份范围。');
    try{
      const s=await snapshot(options,progress,true,inspected.created);
      if(!same(s,inspected))throw Error('资料已变动，请返回并重新核对备份范围。');
      progress('选好位置后将加密并回读核验，请保持应用打开…');
      const result=await call('backupSave',{password});
      return {...s,bytes:result.bytes};
    }finally{
      await bridge('discard').catch(warn);
    }
  }

  async function choose(){
    prepared=null;
    await requireBlank();
    await call('backupChoose');
  }
  function discard(){
    prepared=null;
    inspected=null;
    // A quick close/reopen must never erase a subsequent file selection.
    cleanup=bridge('discard').finally(()=>{cleanup=null;});
    return cleanup;
  }
  function manifestInfo(raw,inventory){
    const {version,summary:s,settings,ids}=raw;
    if(version!==1)throw Error('无法读取此版本的备份，请更新白璃后再试。');
    require(s&&typeof s.full==='boolean'&&typeof s.ledger==='boolean'&&Array.isArray(ids)&&
      ids.length===s.threads&&ids.length<=16384&&new Set(ids).size===ids.length);
    const summary={ledger:s.ledger,full:s.full};
    for(const k of [...counts,'missing','omitted','created']){
      require(Number.isSafeInteger(s[k])&&s[k]>=0);
      summary[k]=s[k];
    }
    require(s.created<=8640000000000000&&Array.isArray(s.examples)&&s.examples.length<=3&&
      s.examples.every(v=>typeof v==='string'&&v.length<=48));
    summary.examples=s.examples;
    const lengths=inventory.lengths;
    const files=new Map(Object.entries(inventory.images));
    const entries=Object.keys(lengths);
    require(entries.length===1+s.refs+s.threads+s.images&&files.size===s.images&&
      new Set(files.values()).size===files.size);
    for(const [name,target] of files)require(/^g\d+\.(png|webp|jpg)$/.test(name)&&isDrawingFile(target)&&lengths[name]>0);
    const prefs=backupSchema.preferences(settings,{full:s.full,importing:true});
    require(album(prefs).length===s.refs);
    summary.bytes=entries.reduce((n,name)=>n+lengths[name],0);
    return {summary,files,prefs,ids,lengths};
  }

  // Preflight reads the same immutable private copy that will be used after confirmation.
  async function readRecords(plan,progress,destination){
    const {summary:s,files,prefs,ids,lengths}=plan;
    const refs=album(prefs),seen=new Set(),stats=baseStats(prefs);
    const options={full:s.full,ledger:s.ledger,files,personas:prefs.personas,importing:true};
    let latest;
    for(let i=0;i<refs.length;i++){
      const name='r'+i+'.json';
      const r=backupSchema.reference(await readJson(name,lengths[name]));
      require(refs[i].id===r.id);
      if(destination)await access(destination,'artRefs','add',r);
    }
    for(const [i,key] of ids.entries()){
      progress((destination?'正在恢复对话 ':'正在核对对话 ')+(i+1)+' / '+ids.length);
      const name='t'+i+'.json';
      const t=backupSchema.thread(await readJson(name,lengths[name]),options);
      require(t.id===key);
      for(const m of t.messages)if(m.file){
        require(!seen.has(m.file));
        seen.add(m.file);
      }
      countThread(stats,t);
      if(!latest||t.updated>latest.updated)latest={id:t.id,updated:t.updated};
      if(destination)await access(destination,'threads','add',t);
    }
    require(counts.every(k=>s[k]===stats[k])&&seen.size===files.size);
    return latest?.id||null;
  }
  async function preflight(password,progress){
    await requireBlank();
    prepared=null;
    progress('正在解密并检查文件完整性…');
    const inventory=await bridge('unpack',{password});
    const raw=await readJson('manifest.json',inventory.lengths['manifest.json']);
    const plan=manifestInfo(raw,inventory);
    await readRecords(plan,progress);
    await requireBlank();
    prepared=plan;
    return plan.summary;
  }

  async function verify(database,settings,s){
    const prefs=backupSchema.preferences(settings,{full:s.full,importing:true});
    const stats=baseStats(prefs);
    require(await access(database,'artRefs','count')===s.refs);
    for(const {id} of album(prefs))
      require(backupSchema.reference(await access(database,'artRefs','get',id)).id===id);
    const names=[];
    for(const key of await access(database,'threads','getAllKeys')){
      const t=await access(database,'threads','get',key);
      require(t.mode==='chat'&&t.id===key&&prefs.personas.some(p=>p.id===t.personaId));
      countThread(stats,t);
      for(const m of t.messages){
        require(!m.task&&!m.job&&m.state!=='running');
        if(m.file)names.push(m.file);
      }
    }
    require(counts.every(k=>stats[k]===s[k])&&new Set(names).size===names.length);
    return names;
  }
  async function rollback(record){
    if(record.slot===slotName()){
      const previous=JSON.parse(record.previous);
      localStorage.setItem('prefs',record.previous);
      for(const k of Object.keys(pref))delete pref[k];
      Object.assign(pref,previous);
    }
    await bridge('finish',{slot:slotName()});
    await removeSlot(record.slot);
    localStorage.removeItem(journalKey);
  }
  async function restore(progress){
    if(!prepared)throw Error('请先检查备份文件。');
    await requireBlank();
    const plan=prepared;
    prepared=null;
    const slot='baili-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),
      b=>b.toString(16).padStart(2,'0')).join('');
    const record={slot,previous:JSON.stringify(pref),summary:plan.summary};
    let destination;
    try{
      localStorage.setItem(journalKey,JSON.stringify(record));
      destination=await openDatabase(slot,true);
      const chat=await readRecords(plan,progress,destination);
      progress('正在核对恢复后的对话和图片…');
      const names=await verify(destination,plan.prefs,plan.summary);
      require(names.every(name=>isDrawingFile(name)));
      destination.close();
      await bridge('install',{slot});
      const next={...pref,...plan.prefs,mode:'chat',chat,lastPersona:plan.prefs.defaultPersona,
        work:null,backupSlot:slot};
      // This single write changes both the preferences and the database pointer.
      localStorage.setItem('prefs',JSON.stringify(next));
    }catch(e){
      destination?.close();
      if(localStorage.getItem(journalKey))await rollback(record);
      throw e.name==='QuotaExceededError'?storageError():e;
    }
    location.reload();
  }
  async function recover(){
    const record=JSON.parse(localStorage.getItem(journalKey)||'null');
    if(!record){
      if(info.backupPending){
        const result=await bridge('finish',{slot:slotName()});
        if(result.incomplete)return {message:'上次备份未完成，请删除残留文件并重新导出。'};
      }
      return;
    }
    if(slotName()===record.slot){
      let target;
      try{
        target=await openDatabase(record.slot);
        const names=await verify(target,pref,record.summary);
        const result=await bridge('check',{slot:record.slot});
        require(result.images===names.length);
        for(let pos=0;pos<names.length;pos+=256){
          const batch=names.slice(pos,pos+256);
          const sizes=await bridge('sizes',{files:batch});
          require(batch.every(name=>sizes[name]>0));
        }
        localStorage.removeItem(journalKey);
      }catch{
        target?.close();
        await rollback(record);
        return {message:'恢复校验未通过，已回到原资料。'};
      }
      target.close();
      await bridge('finish',{slot:record.slot}).catch(warn);
      return {summary:record.summary};
    }
    await rollback(record);
    return {message:'上次恢复没有完成，已保留原资料，可以重新导入。'};
  }
  return {inspect,exportFile,choose,preflight,restore,discard,recover};
})();
