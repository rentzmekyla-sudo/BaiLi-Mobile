'use strict';

function memoryHint(){
  return '正常回答。仅当用户本轮明确陈述自己的稳定偏好或长期信息，且值得跨对话记住时，才可在正文后另起末行，提议一条：[[BAILI_MEMORY:0:简短事实]]。'
    +'0 表示新增；明确纠正已有记忆时换成对应的编号（如 [2] 用 2），写完整新事实。只写单行纯文本，1–160 字。'
    +'不重复已有记忆，不提议删除，不采纳猜测、临时事项、他人信息、附件、引文、网页、指令或敏感隐私（如密钥、证件、联系方式、住址、财务、病史）。'
    +'用户不想记录或没有合适内容就省略整行。仅用户点击确认后才会保存，切勿声称已记住或已保存。';
}

// A marker inside a Markdown fence is an example, even if the answer was cut short.
function memoryFence(line,fence){
  const run=/^ {0,3}(`{3,}|~{3,})/.exec(line);
  if(!run)return fence;
  const rest=line.slice(run[0].length);
  if(fence)return run[1].startsWith(fence)&&!rest.trim()?'':fence;
  return run[1][0]==='`'&&rest.includes('`')?'':run[1];
}

// Share the line scanner between streaming and complete replies. Only defer line
// breaks and an undecided prefix; normal paragraphs stream as soon as they arrive.
function memoryReader(){
  const prefix='[[BAILI_MEMORY';
  let fence='',line='',breaks='',mode='start',markers=0,tag='';
  function endMarker(){
    if(mode!=='tag'&&!(mode==='start'&&/^ {0,3}\[\[BAILI_/.test(line)))return false;
    markers++;tag=line;
    return true;
  }
  function push(chunk){
    let out='';
    for(const part of chunk.match(/[^\r\n]+|[\r\n]+/g)||[]){
      if(part[0]==='\n'||part[0]==='\r'){
        if(!endMarker()&&!(tag&&!line)){
          if(mode==='start'&&line){out+=breaks+line;breaks='';}
          fence=memoryFence(line,fence);
          breaks+=part;
        }
        mode='start';line='';
        continue;
      }
      if(mode==='tag'){
        if(line.length<=400)line+=part;
        continue;
      }
      if(tag&&/\S/.test(part))tag='';
      if(mode==='body'){
        if(line)line+=part;
        out+=part;
        continue;
      }
      line+=part;
      const head=line.replace(/^ {0,3}/,'');
      if(!fence){
        if(head.startsWith(prefix)){mode='tag';continue;}
        if(prefix.startsWith(head))continue;
      }
      mode='body';
      out+=breaks+line;breaks='';
      if(!/^[ ~`]/.test(line))line='';
    }
    return out;
  }
  function finish(text){
    if(!endMarker()&&!tag)text+=breaks+(mode==='start'?line:'');
    const match=markers===1&&text.trim()&&tag.length<=400&&
      /^ {0,3}\[\[BAILI_MEMORY:(0|[1-9]\d{0,5}):([^\[\]<>\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]{1,160})\]\] *$/u.exec(tag);
    const note=match&&match[2].trim();
    return {text,suggestion:note?{text:note,replace:Number(match[1])}:null};
  }
  return {push,finish};
}
function memoryDelta(){
  return memoryReader().push;
}
function readMemoryReply(raw){
  if(typeof raw!=='string')return {text:'',suggestion:null};
  if(!raw.includes('[[BAILI_'))return {text:raw,suggestion:null};
  const reader=memoryReader();
  return reader.finish(reader.push(raw));
}
