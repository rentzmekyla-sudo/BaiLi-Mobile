'use strict';

// Use the same projection in both directions. A decrypted file is not a live app object.
const backupSchema=(()=>{
  function check(ok,field='资料'){
    if(!ok)throw Error('备份中的'+field+'不完整或格式不正确。');
  }
  function list(value,limit,field){
    check(Array.isArray(value)&&value.length<=limit,field);
    return value;
  }
  function text(value,limit,required=false){
    check(typeof value==='string'&&value.length<=limit&&(!required||value.trim()),'文字');
    return value;
  }
  function number(value,max=Number.MAX_SAFE_INTEGER){
    check(Number.isSafeInteger(value)&&value>=0&&value<=max,'数量或时间');
    return value;
  }
  function flag(value,fallback=false){
    if(value===undefined)return fallback;
    check(typeof value==='boolean','开关');
    return value;
  }
  function id(value,seen){
    check(typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value),'编号');
    if(seen){
      if(seen.has(value))throw Error('备份中出现重复编号。');
      seen.add(value);
    }
    return value;
  }
  function memories(entries=[]){
    const seen=new Set();
    return list(entries,24,'记忆').map(x=>({id:id(x?.id,seen),text:text(x.text,160,true)}));
  }
  function albumId(value,seen){
    check(!builtinRef(value)&&!['smart','auto','none'].includes(value),'相册编号');
    return id(value,seen);
  }
  function preferences(source,{full,missingRefs=new Set(),importing=false}){
    const owners=new Set(),albums=new Set();
    const personas=list(source.personas,1000,'人设').map(p=>{
      const key=id(p?.id,owners),known=new Set();
      const profile={id:key,name:text(p.name,24,true),notes:text(p.notes??'',4000),
        memories:memories(p.memories),shareNew:flag(p.shareNew,true),
        galleryView:flag(p.galleryView,true),gallery:[]};
      if(key==='baili')check(p.name==='白璃','默认白璃');
      else profile.prompt=text(p.prompt,8000,true);
      // Convert old artRefs locally. The archive itself always has an explicit gallery.
      const items=importing?p.gallery:galleryItems(p);
      for(const r of list(items,12,'人设图库')){
        const ref=id(r?.id,known);
        if(!builtinRef(ref)){
          albumId(ref,albums);
          if(!full||missingRefs.has(ref)){
            check(!importing,'精简包人设图');
            continue;
          }
        }
        profile.gallery.push({id:ref,label:text(r.label,24,true),purpose:text(r.purpose??'',80),
          chat:flag(r.chat),auto:flag(r.auto)});
      }
      const choice=defaultRef(p);
      if(choice==='smart'||choice==='none'||profile.gallery.some(r=>r.id===choice))profile.artRef=choice;
      else{
        check(!importing,'固定参考图');
        profile.artRef='none';
      }
      return profile;
    });
    check(personas[0]?.id==='baili'&&owners.has(source.defaultPersona),'默认人设');
    const style=source.artStyle??{preset:'soft',custom:''},stickers=source.stickers??'natural';
    check(typeof style.preset==='string'&&Object.prototype.hasOwnProperty.call(artStyles,style.preset),'画风');
    check(typeof stickers==='string'&&validStickerMode(stickers),'表情模式');
    return {personas,defaultPersona:source.defaultPersona,stickers,artReview:'manual',
      artStyle:{preset:style.preset,custom:text(style.custom??'',500)},
      memorySuggestions:flag(source.memorySuggestions,true),chatDraw:flag(source.chatDraw,true),
      autoSearch:flag(source.autoSearch,true)};
  }
  function media(data,mime,limit){
    const prefix='data:'+mime+';base64,';
    check(typeof data==='string'&&data.startsWith(prefix)&&data.length<=prefix.length+4*Math.ceil(limit/3),'附件');
    const encoded=data.slice(prefix.length);
    check(encoded.length%4===0&&!/[^a-zA-Z0-9+/=]/.test(encoded),'附件');
    let bytes;
    try{bytes=atob(encoded);}catch{check(false,'附件');}
    const valid=mime==='image/jpeg'?bytes.startsWith('\xff\xd8\xff'):
      mime==='image/png'?bytes.startsWith('\x89PNG\r\n\x1a\n'):
      mime==='image/webp'?bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP':
      mime==='application/pdf'&&bytes.slice(0,1024).includes('%PDF-');
    check(valid&&bytes.length<=limit,'图片或 PDF');
    return bytes.length;
  }
  function reference(source){
    const key=albumId(source?.id);
    media(source.data,'image/jpeg',1024*1024);
    return {id:key,data:source.data};
  }
  function attachment(a){
    check(a&&typeof a==='object','附件');
    if(a.text!=null){
      check(!a.data&&!a.preview,'文字附件');
      const body=text(a.text,maxText,true);
      return {name:text(a.name,256,true),text:body,mime:'text/plain',
        size:number(a.size??new TextEncoder().encode(body).length,6*1024*1024)};
    }
    const image=typeof a.data==='string'&&/^data:image\/(jpeg|png|webp);base64,/.exec(a.data);
    if(image)return {data:a.data,size:media(a.data,'image/'+image[1],maxSize)};
    const mime='application/pdf';
    const doc={name:text(a.name,256,true),mime,data:a.data,size:media(a.data,mime,6*1024*1024)};
    if(a.pages!=null)doc.pages=number(a.pages);
    if(a.preview){
      media(a.preview,'image/jpeg',2*1024*1024);
      doc.preview=a.preview;
    }
    return doc;
  }
  function attachments(m,out,{full,importing}){
    const kept=[];
    let omitted=number(m.omittedAttachments??0,maxAttachments);
    for(const raw of list(attachmentsOf(m),maxAttachments-omitted,'附件')){
      if(!full&&raw?.text==null){
        check(!importing,'精简包附件');
        omitted++;
        continue;
      }
      const a=attachment(raw);
      check(!validateAttachment({mode:'chat'},kept,a),'附件总量');
      kept.push(a);
    }
    if(kept.length)out.attachments=kept;
    if(omitted)out.omittedAttachments=omitted;
  }

  function drawing(source,person){
    const art={prompt:text(source.prompt,10000,true),model:text(source.model??'',256)};
    if(source.description!=null)art.description=text(source.description,4000);
    if(source.style!=null)art.style=text(source.style,500);
    for(const [key,,,options] of artFields){
      if(options.some(([value])=>value===source[key]))art[key]=source[key];
    }
    if(source.refLabel!=null)art.refLabel=text(source.refLabel,24);
    // Deleted or omitted references are historical labels only; never substitute another image.
    if(source.refId&&person.gallery.some(r=>r.id===source.refId))art.refId=source.refId;
    else art.refChoice='none';
    return art;
  }
  function generated(m,out,{files,full,importing}){
    if(m.omittedFile){
      check(!m.file&&m.omittedFile===true,'省略的成图');
      out.omittedFile=true;
    }else if(m.file){
      const mapped=files.get(m.file);
      const archive=name=>typeof name==='string'&&/^g\d+\.(png|webp|jpg)$/.test(name);
      if(importing){
        check(full&&archive(m.file)&&isDrawingFile(mapped),'成图引用');
      }else{
        check(isDrawingFile(m.file),'成图引用');
        if(!full||!mapped){out.omittedFile=true;return;}
        check(archive(mapped),'成图编号');
      }
      check(m.file.split('.')[1]===mapped.split('.')[1],'成图类型');
      out.file=mapped;
    }else check(out.state!=='done','成图引用');
  }
  function message(m,seen,drawings,person,options){
    check(m?.role==='user'||m?.role==='assistant','消息角色');
    const out={messageId:id(m.messageId,seen),role:m.role,time:number(m.time??0),text:text(m.text??'',8*1024*1024)};
    if(m.sticker!=null){check(validSticker(m.sticker),'表情');out.sticker=m.sticker;}
    if(m.localSticker===true)out.localSticker=true;
    if(m.role==='user'){
      check(!m.file&&!m.omittedFile&&!m.reviewId,'消息来源');
      if(m.drawing===true)out.drawing=true;
      if(m.textOnly===true)out.textOnly=true;
      attachments(m,out,options);
    }else{
      // Never copy errors verbatim: service diagnostics may quote configuration or a request.
      out.state=m.state==='done'?'done':'error';
      if(out.state==='error')out.error='这条历史回复未完成。';
      if(m.speaker!=null)out.speaker=text(m.speaker,24);
      if(m.drawing){
        out.drawing=drawing(m.drawing,person);
        if(m.drawing.editId!=null){
          check(drawings.has(m.drawing.editId)&&!m.drawing.refId,'修改底图');
          out.drawing.editId=m.drawing.editId;
        }
        generated(m,out,options);
        if(out.state==='done')drawings.add(out.messageId);
      }else check(!m.file&&!m.omittedFile,'成图来源');
      if(m.reviewId!=null){
        check(drawings.has(m.reviewId)&&!m.drawing,'回看来源');
        out.reviewId=m.reviewId;
      }
      if(m.reviewTextOnly===true)out.reviewTextOnly=true;
      if(m.galleryId!=null){
        out.galleryId=id(m.galleryId);
        out.galleryLabel=text(m.galleryLabel,24,true);
      }
      if(m.search===true){
        out.search=true;
        out.searched=flag(m.searched);
        if(m.lookupQuery)out.lookupQuery=text(m.lookupQuery,500);
        out.sources=list(m.sources??[],12,'搜索来源').map(s=>{
          const url=webUrl(text(s?.url,8192,true));
          check(url,'搜索地址');
          return {url,title:text(s.title??'',1024),snippet:text(s.snippet??'',1024)};
        });
      }
    }
    return out;
  }
  function ledgerRows(rows,importing){
    const seen=new Set();
    return list(rows,100000,'账本').map((r,i)=>{
      check(r?.kind==='chat'||r?.kind==='image','账本类型');
      // Original receipt IDs double as background job handles. Give historical rows local IDs.
      if(importing)id(r.id,seen);
      const line={id:'history_'+i,kind:r.kind,time:number(r.time),model:text(r.model??'',256)};
      if(r.kind==='image')line.images=number(r.images);
      for(const k of ['input','output','total','cached','reasoning','cacheWrite']){
        if(r[k]!=null)line[k]=number(r[k]);
      }
      if(r.cacheWriteStandalone===true)line.cacheWriteStandalone=true;
      if(r.cost!=null){
        check(Number.isFinite(r.cost)&&r.cost>=0&&typeof r.currency==='string'&&/^[A-Z]{3}$/.test(r.currency),'实报费用');
        line.cost=r.cost;
        line.currency=r.currency;
      }else{
        const estimate=r.estimate!==undefined?r.estimate:importing?null:BailiPricing.quote(line,feeSettings());
        check(estimate===null||(Number.isFinite(estimate)&&estimate>=0),'估计费用');
        line.estimate=estimate;
      }
      return line;
    });
  }
  function thread(source,options){
    check(source?.mode==='chat','对话模式');
    const key=!options.importing&&source.personaId==null?'baili':source.personaId;
    const person=options.personas.find(p=>p.id===key);
    check(person,'对话所属人设');
    check(!options.importing||typeof source.shared==='boolean','记忆范围');
    const seen=new Set(),drawings=new Set();
    const out={id:id(source.id),mode:'chat',title:text(source.title??'',512),updated:number(source.updated??0),
      personaId:key,shared:flag(source.shared,true),privateNotes:text(source.privateNotes??'',4000),
      privateMemories:memories(source.privateMemories),
      messages:list(source.messages,100000,'消息').map(m=>message(m,seen,drawings,person,options))};
    if(options.ledger)out.ledger=ledgerRows(source.ledger??[],options.importing);
    else if(options.importing)check(source.ledger==null,'账本范围');
    return out;
  }
  return Object.freeze({preferences,reference,thread});
})();

