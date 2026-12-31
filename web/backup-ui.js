'use strict';

const backupUI=(()=>{
  let busy=false,selected=false;
  const field=name=>$('#backup'+name);
  const button=(action,text,symbol)=>`<button type="button" data-backup="${action}" class="primary">${icon(symbol)}${text}</button>`;
  const back='<button type="button" data-backup="back">返回</button>';

  function show(title,body,actions=''){
    open('backup',title,`<div class="backupBody">${body}</div>
      <div class="backupFoot">
        <div id="backupError" role="alert" hidden></div>
        <div id="backupProgress" class="pulse" role="status" hidden>${icon('loader-circle')}<span></span></div>
        <div class="backupActions" ${actions?'':'hidden'}>${actions}</div>
      </div>`);
    const root=sheet.querySelector('.backupBody');
    root.onclick=sheet.querySelector('.backupActions').onclick=e=>{
      const action=e.target.closest('[data-backup]')?.dataset.backup;
      if(action&&!busy)trigger(action);
    };
    root.onchange=e=>{
      if(!busy&&e.target.matches('input[name=backupMode],#backupLedger'))trigger('inspect');
    };
    root.onkeydown=e=>{
      if(e.key!=='Enter'||e.isComposing||busy||e.target.type!=='password')return;
      e.preventDefault();
      if(e.target===field('Password')&&field('Confirm'))field('Confirm').focus();
      else trigger(field('Confirm')?'save':'check');
    };
  }
  function progress(text){
    const el=field('Progress');
    if(!el)return;
    el.hidden=!text;
    el.querySelector('span').textContent=text;
    sheet.querySelector('.backupActions').hidden=!!text||!sheet.querySelector('.backupActions button');
  }
  function lock(value){
    busy=value;
    sheet.querySelectorAll('button,input').forEach(el=>{el.disabled=value;});
    if(!value)progress('');
  }
  function error(message){
    const el=field('Error');
    el.textContent=message;
    el.hidden=!message;
  }
  function clearPassword(){
    for(const input of sheet.querySelectorAll('input[type=password]'))input.value='';
  }
  function home(){
    const row=(action,symbol,title,detail)=>`<button type="button" class="backupRow" data-backup="${action}">
      ${icon(symbol)}<span>${title}<small>${detail}</small></span>${icon('chevron-right')}</button>`;
    show('数据与备份',`
      <div class="backupHero">
        <div><b>换手机，也能接着聊</b><p>把对话、记忆和画作保存在一份加密文件里。</p></div>
        <img src="listen.webp" alt="">
      </div>
      ${row('export','download','导出备份','选好内容，设置口令并保存到本地')}
      ${row('import','folder-open','从文件恢复','选择 .baili 文件，先检查再确认')}
      <div class="backupNotes">
        <b>${icon('shield-check')}换机前请留意</b>
        <p>只能恢复到还没有个人资料的设备。请先保留旧手机上的资料，等新手机恢复后再核对。</p>
        <p>密钥、接口地址、电脑配对和工作任务不随备份迁移。换机后请重新配置。</p>
      </div>`);
  }
  function summary(s,estimate=false){
    const counts=[['对话',s.threads],['人设',s.personas],['记忆',s.memories],
      ['成图',s.images],['相册图',s.refs],['附件',s.attachments]];
    const date=new Date(s.created).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    return `<section class="backupSummary">
      <div><b>${s.full?'完整备份':'精简备份'}</b><span>${estimate?'预计 ':''}${bytesText(s.bytes)}</span></div>
      <dl>${counts.map(([name,count])=>`<div><dt>${name}</dt><dd>${esc(count)}</dd></div>`).join('')}</dl>
      ${estimate?'':`<small>${esc(date)} · ${s.ledger?'含账本':'不含账本'}</small>`}
    </section>`;
  }
  function omissions(s,confirm=false){
    if(!s.omitted&&!s.missing)return '';
    const parts=[];
    if(s.missing)parts.push(`原件缺失 ${esc(s.missing)} 项`);
    if(s.omitted)parts.push(`省略 ${esc(s.omitted)} 项`);
    const examples=(s.examples||[]).slice(0,3).map(esc).join('、');
    return `<div class="backupOmissions">${parts.join(' · ')}${examples?`<small>${examples}</small>`:''}
      ${s.missing&&confirm?'<label class="check"><input type="checkbox" id="backupMissing">跳过缺失的原件，继续备份</label>':''}</div>`;
  }
  function password(again){
    const field=(name,title,placeholder)=>`<label>${title}<input type="password" id="backup${name}" maxlength="128" autocomplete="off"
      autocapitalize="none" spellcheck="false" enterkeyhint="${again&&name==='Password'?'next':'done'}" placeholder="${placeholder}"></label>`;
    return field('Password',again?'设置备份口令':'备份口令',again?'8 至 128 个字符':'输入导出时设置的口令')+
      (again?field('Confirm','确认口令','再次输入备份口令'):'');
  }
  const scopeText=full=>full?'带上成图、人设图、照片和 PDF。其他文档保留已提取的文字。':
    '保留文字、内置人设图和表情。省略成图、相册图、照片和 PDF。';
  function exportPage(s){
    show('导出备份',`
      <div class="backupMode" role="radiogroup" aria-label="备份范围">
        <label><input id="backupFull" type="radio" name="backupMode" ${s.full?'checked':''}><span>完整</span></label>
        <label><input id="backupLite" type="radio" name="backupMode" ${s.full?'':'checked'}><span>精简</span></label>
      </div>
      <p id="backupScope">${scopeText(s.full)}</p>
      <div id="backupStats">${summary(s,true)}${omissions(s,true)}</div>
      <label class="check backupLedger"><input type="checkbox" id="backupLedger" ${s.ledger?'checked':''}>一并导出小账本</label>
      ${password(true)}
      <p>备份包含私聊、记忆和正文里的私人信息。请妥善保管文件和口令，口令遗失后无法找回。</p>`,
      back+button('save','选择保存位置','download'));
  }
  function passwordPage(){
    show('从文件恢复',`
      <div class="backupNotes"><b>${icon('shield-check')}先检查备份文件</b>
        <p>检查时不会改动本机资料。你可以先核对内容和数量，再决定是否恢复。</p></div>
      ${password(false)}`,back+button('check','检查备份','file-text'));
  }
  function review(s){
    show('确认恢复',`
      <h3>${icon('circle-check')}备份检查通过</h3>
      ${summary(s)}${omissions(s)}
      <p>确认后，备份内容会存到这部手机。本机已有的密钥和电脑配对会保留，成图回看默认设为手动。</p>
      <p>请先保留旧手机上的资料，恢复后核对聊天、人设和图片。</p>`,
      back+button('restore','确认恢复','rotate-ccw'));
  }
  function report(s,exported=false){
    selected=false;
    busy=false;
    show(exported?'备份完成':'恢复完成',`
      <h3>${icon('circle-check')}${exported?'已保存并核验备份文件':'资料已恢复到这部手机'}</h3>
      ${summary(s)}${omissions(s)}
      <p>${exported?'请把 .baili 文件和口令分开保管。换机时，在新手机的「数据与备份」中选择「从文件恢复」。':
        '请检查聊天、记忆和原图。新手机需要重新设置接口和密钥，如需使用工作功能，请重新配对电脑。'}</p>`,
      button('done','完成','check'));
  }

  function options(){
    return {full:field('Full').checked,ledger:field('Ledger').checked};
  }
  function validPassword(){
    const pass=field('Password'),confirm=field('Confirm');
    const missing=field('Missing');
    if(missing&&!missing.checked){
      error('请先确认是否跳过缺失的原件。');
      missing.focus();
    }else if(pass.value.length<8||!pass.value.trim()){
      error('请输入至少 8 个字符的备份口令。');
      pass.focus();
    }else if(confirm&&pass.value!==confirm.value){
      error('两次输入的口令不一致，请再确认一次。');
      confirm.focus();
    }else return true;
    return false;
  }
  async function trigger(action){
    if(busy)return;
    if(action==='done')return closeSheet();
    error('');
    if((action==='save'||action==='check')&&!validPassword())return;
    lock(true);
    let reloading=false;
    try{
      switch(action){
        case 'export':
          progress('正在统计本机资料…');
          exportPage(await backup.inspect({full:true,ledger:false},progress));
          break;
        case 'inspect':{
          progress('正在更新备份范围…');
          const s=await backup.inspect(options(),progress);
          field('Stats').innerHTML=summary(s,true)+omissions(s,true);
          field('Scope').textContent=scopeText(s.full);
          break;
        }
        case 'save':{
          progress('正在准备加密备份…');
          const request=backup.exportFile(options(),field('Password').value,progress);
          clearPassword();
          report(await request,true);
          break;
        }
        case 'import':
          progress('请选择 .baili 文件…');
          await backup.choose();
          selected=true;
          passwordPage();
          break;
        case 'check':{
          progress('正在检查备份文件…');
          const request=backup.preflight(field('Password').value,progress);
          clearPassword();
          review(await request);
          break;
        }
        case 'restore':
          progress('正在恢复资料，请保持应用打开…');
          await backup.restore(progress);
          // Do not discard committed files between the dataset switch and page reload.
          reloading=busy;
          return;
        case 'back':
          clearPassword();
          if(selected){
            progress('正在清理临时文件…');
            await backup.discard();
            selected=false;
          }
          home();
      }
    }catch(e){
      clearPassword();
      if(action==='restore'||action==='inspect'){
        if(selected)await backup.discard().catch(warn);
        selected=false;
        home();
      }
      if(e.message!=='已取消')error(e.message||'未能完成操作，请重试。');
    }finally{
      if(!reloading){
        if(modal==='backup')lock(false);
        else busy=false;
      }
    }
  }
  function leave(){
    clearPassword();
    if(selected)backup.discard().catch(warn);
    selected=false;
  }
  return {home,busy:()=>busy,leave,report};
})();
const backupSheet=backupUI.home,backupBusy=backupUI.busy,backupLeave=backupUI.leave,backupReport=backupUI.report;
