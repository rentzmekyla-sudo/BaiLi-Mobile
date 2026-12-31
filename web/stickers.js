'use strict';

iconNodes.smile=[['circle',{cx:12,cy:12,r:9}],['path',{d:'M8 14a5 5 0 0 0 8 0M9 9h.01M15 9h.01'}]];
const stickerNames=['你好','委屈','开心','疑惑','生气','大哭','发呆','害羞','惊讶','晚安','得意','捂脸','喝茶','加油','星星眼','无语'];
const stickerModes={natural:'自然',lively:'活泼',off:'关闭'};
const validStickerMode=mode=>Object.prototype.hasOwnProperty.call(stickerModes,mode);
const stickerMode=()=>validStickerMode(pref.stickers)?pref.stickers:'natural';
const stickerDrafts=new WeakMap();
const validSticker=id=>Number.isInteger(id)&&id>=0&&id<stickerNames.length;
const stickerSrc=id=>'expression-'+String(id).padStart(2,'0')+'.webp';
const stickerName=id=>'白璃 · '+stickerNames[id];

function stickerHTML(id){
  if(!validSticker(id))return '';
  return '<button class="stickerInChat" data-act="viewSticker" data-i="'+id+'" aria-label="查看表情：'+stickerName(id)+'">'+
    '<img loading="lazy" src="'+stickerSrc(id)+'" alt="'+stickerName(id)+'"></button>';
}
function renderStickerDraft(){
  const el=$('#stickerDraft'),id=stickerDrafts.get(current);
  el.hidden=!isChat()||!validSticker(id);
  el.innerHTML=el.hidden?'':'<button data-act="stickers" title="更换表情"><img src="'+stickerSrc(id)+'" alt="">'+
    stickerName(id)+'</button>'+tool('clearSticker','x','移除表情');
}
function stickerSheet(){
  if(!isChat())return;
  const selected=stickerDrafts.get(current);
  open('stickers','白璃表情包',
    '<div class="stickerSetting"><b>白璃自动配表情</b><div role="group" aria-label="自动配表情">'+
    Object.entries(stickerModes).map(([mode,name])=>'<button data-act="stickerMode" data-id="'+mode+
      '" aria-pressed="'+(mode===stickerMode())+'">'+name+'</button>').join('')+'</div></div>'+
    '<p id="stickerHint"></p><div class="stickerGrid">'+stickerNames.map((name,id)=>
      '<button data-act="viewSticker" data-i="'+id+'" aria-pressed="'+(id===selected)+'">'+
      '<img src="'+stickerSrc(id)+'" alt=""><span>'+name+'</span></button>').join('')+
    '</div><p class="stickerCredit">点表情预览或放入输入框 · 插画 bschili</p>');
  updateStickerMode();
}
function updateStickerMode(mode){
  if(mode&&validStickerMode(mode)){
    const old=pref.stickers;
    pref.stickers=mode;
    try{remember();}catch(e){pref.stickers=old;return toast('未能保存表情设置');}
  }
  for(const btn of sheet.querySelectorAll('[data-act="stickerMode"]'))
    btn.setAttribute('aria-pressed',String(stickerMode()===btn.dataset.id));
  $('#stickerHint').textContent={
    natural:'白璃偶尔会随回复配一张。试着说「发个晚安表情」。',
    lively:'白璃会更常在闲聊时配表情，每条最多一张。',
    off:'白璃只在你主动要表情时发。你仍可以自己选图。'
  }[stickerMode()];
}
function viewSticker(id){
  if(!isChat()||!validSticker(id))return;
  open('stickerPreview',stickerName(id),
    '<img class="stickerLarge" src="'+stickerSrc(id)+'" alt="'+stickerName(id)+'">'+
    '<p>发给聊天模型的是表情含义，图片留在手机上。</p>'+
    '<div class="stickerFoot"><button data-act="stickers">'+icon('arrow-left')+'全部表情</button>'+
    '<button class="primary" data-act="chooseSticker" data-i="'+id+'">'+icon('plus')+'放入输入框</button></div>');
}
function chooseSticker(id){
  if(!isChat())return;
  if(validSticker(id))stickerDrafts.set(current,id);
  else stickerDrafts.delete(current);
  closeSheet();syncDraft();
}

// A direct request for a packaged sticker is a local action, not a drawing request.
function stickerTopic(text){
  if(!/表情包?|贴纸|stickers?/i.test(text))return false;
  const s=text.trim().replace(/^(?:白璃|璃璃|小璃|龙龙|大肥龙)[，,！!：:\s]*/,'');
  if(/^(?:\/(?:draw|image)|draw|paint|generate)\s/i.test(s))return false;
  // “来张你画好的表情包” and “画一张表情包” have different costs.
  return !/^(?:请你?|能不能|可以|我想让你|麻烦你?|你|帮我|给我|替我|为我|再|重新|现在|直接|来|试着|新)*(?:画|绘制|制作|做|生成|创作|设计|生图)(?!好|过|完|的|师|图功能)/.test(s);
}
function wantsPlainText(text){
  return /(?:别|不想|不要|不用|禁止|无需|不许|不加|不带|不发|不配|不需要).{0,10}(?:表情|配图|贴纸|发图|图片)|(?:只|纯).{0,8}(?:文字|文本)|(?:文字|文本)(?:回答|回复)?(?:就好|就行|即可)/.test(text);
}
function requestedSticker(t,text){
  if(t.mode!=='chat'||t.personaId!=='baili'||text.length>56||!stickerTopic(text)||wantsPlainText(text)||
     hasAttachments(t)||stickerDrafts.has(t)||textOnly.has(t))return;
  let s=text.replace(/[\s，,！!。~～？?、]/g,'').replace(/^(?:白璃|璃璃|龙龙|小璃|大肥龙)/,'');
  if(/^(?:表情包|贴纸)呢?$/.test(s))s='发个表情包';
  const m=s.match(/^(?:请|能不能|可以|麻烦)?(?:你)?(?:给我|帮我|给咱)?(?:再)?(?:来|发送|发|给|回|丢|整|想看|我想看|我想要)(?:给我|我)?(?:一)?(?:个|张|枚|只)?(?:你|白璃|龙龙|璃璃|小璃|大肥龙)?(?:的)?(.*?)(?:的)?(?:表情包?|贴纸)(?:吧|嘛|呀|呗|吗|看看|给我)?$/);
  if(!m)return;
  const want=m[1].replace(/^(?:现成|内置|之前画好|画好|画过|生成好|已有|收藏)的?/,'').replace(/的$/,'');
  const id=stickerNames.indexOf(want);
  if(id>=0)return id;
  if(!want||/^(?:随机|可爱|好玩|萌|可可爱爱)$/.test(want)){
    const happy=[0,2,7,12,14,10];
    return happy[(happy.indexOf(last(t)?.sticker)+1)%happy.length];
  }
  if(/^(?:睡觉|困困|睡着|睡了)$/.test(want))return 9;
  if(/^(?:笑|微笑|笑脸|高兴|快乐)$/.test(want))return 2;
  if(/^(?:哭哭|哭|流泪|哭泣)$/.test(want))return 5;
  if(/^(?:问号|疑问|懵)$/.test(want))return 3;
}
function localSticker(t,text,id){
  const time=Date.now();
  t.messages.push({role:'user',time,text,localSticker:true},
    {role:'assistant',speaker:'白璃',time,text:'',state:'done',sticker:id,localSticker:true});
  if(!t.title)t.title=text.slice(0,40);
  searchOverride.delete(t);draft.value='';syncDraft();
  paint(t,true,true);
  return persist(t);
}

// Decide once after the final text (and any memory suggestion) has been parsed.
// A redraw, history reload or settings change must not generate fresh reactions.
function reactToReply(t,m){
  const u=t.messages[t.messages.length-2],mode=stickerMode();
  if(mode==='off'||t.mode!=='chat'||t.personaId!=='baili'||m.state!=='done'||
     !u||u.role!=='user'||u.textOnly||m.drawing||m.reviewId||m.galleryId||m.requestPicture||m.search||m.lookupQuery||
     attachmentsOf(u).length||m.text.length>260||u.text.length>250)return;
  if(wantsPlainText(u.text))return;
  const reply=m.text.trim();
  if(/(?:\x60|https?:\/\/|\n\s*[-*#>]|代码|接口|报错|命令|教程|步骤|翻译|论文|作业|调试|重构|自杀|自残|去世|重病|急救)/i.test(reply+' '+u.text))return;
  const prev=t.messages[t.messages.length-3];
  if(mode==='natural'&&validSticker(prev?.sticker))return;
  const cues=[
    [9,/晚安|好梦|早点睡|睡个好觉|做个.{0,4}梦|困了|💤|😴/],
    [1,/抱抱|抱住|抱紧|摸摸头|受委屈|心疼|🥺/],
    [11,/捂脸|不好意思|好尴尬|脸埋|🫣|🤦/],
    [7,/害羞|脸红|喜欢你|想你了|想你啦|贴贴|蹭蹭|亲亲|😳|💕/],
    [5,/呜呜|哇地哭|要哭啦|😭/],
    [4,/气鼓鼓|气死龙|生气啦|😤|😠/],
    [13,/加油|你能行|我支持你|打气|冲呀|💪/],
    [14,/太棒|好厉害|真厉害|好期待|好漂亮|星星眼|恭喜|🤩/],
    [12,/喝茶|喝口茶|热可可|喝一口|奶茶|☕|🍵/],
    [10,/得意|骄傲|叉腰|那当然|嘿嘿|😏/],
    [2,/哈哈|太好啦|好开心|真开心|好耶|好高兴|笑死|😂|😆|🤣|😄/],
    [8,/居然|震惊|吓一跳|哇[！!，]|😮|😲|😱/],
    [3,/歪头|歪了歪头|一头雾水|没听懂|什么意思呀|🤔/],
    [15,/无语|扶额|😑|🙄/],
    [6,/发呆|放空|走神|愣住/],
    [0,/早安|早上好|晚上好|下午好|中午好|你好呀|欢迎回来|我在呀|我在呢|挥挥|👋/]
  ];
  const match=cues.find(([,re])=>re.test(reply));
  if(match)m.sticker=match[0];
}
