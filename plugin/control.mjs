import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {openLocal} from './pc/windows.mjs';

const origin='http://127.0.0.1:17854';
const app='baili-mobile/1';
const local=async(route,options={})=>fetch(origin+route,{
  redirect:'error',signal:AbortSignal.timeout(2000),...options,
  headers:{Connection:'close',...options.headers}
});
async function state(retry=true){
  try{
    const res=await local('/plugin/status');
    if(res.ok){
      const result=await res.json();
      if(result.app===app)return result;
    }else if(res.status===403){
      const js=await local('/dashboard.js');
      const code=js.ok?await js.text():'';
      if(code.includes('meta[name=baili]')&&code.includes('配对码有效期'))return {legacy:true};
    }
  }catch(err){
    if(err.cause?.code==='ECONNREFUSED')return null;
    if(retry&&['ECONNRESET','UND_ERR_SOCKET','EPIPE'].includes(err.cause?.code)){
      await pause(150);
      return state(false);
    }
  }
  throw Error('无法确认本机 17854 端口上的服务，请检查端口占用情况。');
}
const report=s=>!s?'白璃电脑端未运行。':s.legacy?'原版白璃电脑端正在运行，已沿用原窗口。':
  '白璃电脑端正在运行。'+(s.paired?(s.ready?'已配对，电脑端可接收请求。':'已配对，原网络不可用，请在面板中重连。'):s.waiting?'配对码已生成，等待扫码。':'尚未配对。')+(s.busy?'有任务运行中。':'当前空闲。');

async function launch(){
  const file=fileURLToPath(new URL('./service.mjs',import.meta.url));
  const child=spawn(process.execPath,[file],{detached:true,windowsHide:true,stdio:'ignore',cwd:path.dirname(file)});
  let error=false;
  child.once('error',()=>error=true);
  child.unref();
  for(let i=0;i<100;i++){
    await pause(200);
    const s=await state();
    if(s)return s;
    if(error||child.exitCode!=null)break;
  }
  throw Error('电脑端启动失败。请检查 Node.js 版本、Codex 是否可用及本机端口 17854。');
}
export async function control(action,{show=openLocal}={}){
  if(!['open','status','stop'].includes(action))throw Error('请选择 open、status 或 stop。');
  if(process.env.BAILI_JOB==='1'&&action!=='status')throw Error('手机任务不能管理电脑端服务。');
  const s=await state();
  if(action==='status')return report(s);
  if(action==='open'){
    const running=s||await launch();
    show(origin);
    return report(running)+' 配对页：'+origin;
  }
  if(!s)return report(s);
  if(s.legacy)throw Error('原版电脑端需要在原启动窗口中按 Ctrl+C 停止。');
  const response=await local('/plugin/stop',{method:'POST',headers:{'X-Baili-Plugin':app}});
  if(response.status===409)throw Error('任务仍在运行或正在切换网络，请稍后再停止。');
  if(!response.ok||!(await response.json()).stopped)throw Error('未能停止白璃电脑端。');
  for(let i=0;i<10;i++){
    await pause(100);
    if(!await state())break;
    if(i===9)throw Error('服务尚未完全停止，请稍后查看状态。');
  }
  return '白璃电脑端已停止，保留现有配对和文件。';
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{console.log(await control(process.argv[2]));}
  catch(err){console.error(err.message);process.exitCode=1;}
}
