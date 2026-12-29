import {createInterface} from 'node:readline';
import {control} from './control.mjs';

const actions={open_panel:'open',check_status:'status',stop_service:'stop'};
const tools=[
  ['open_panel','用户要求打开白璃手机助手或连接安卓手机时，启动或复用电脑端并打开本机配对页。'],
  ['check_status','查询白璃电脑端是否运行、是否配对、是否有任务。不会启动服务或获取配对码。'],
  ['stop_service','用户要求停止白璃电脑端时关闭空闲服务，保留配对与文件。不会停止正在运行的任务。']
].map(([name,description])=>({name,description,inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{
  readOnlyHint:name==='check_status',destructiveHint:false,openWorldHint:false,idempotentHint:name!=='open_panel'
}}));
const send=message=>process.stdout.write(JSON.stringify(message)+'\n');
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
  let request;
  try{request=JSON.parse(line);}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});continue;}
  const {method,id,params={}}=request||{};
  if(id===undefined)continue;
  const reply={jsonrpc:'2.0',id};
  if(method==='initialize'){
    const supported=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
    reply.result={protocolVersion:supported.includes(params.protocolVersion)?params.protocolVersion:supported[0],
      capabilities:{tools:{}},serverInfo:{name:'baili-mobile',version:'1.0.1'}};
  }else if(method==='ping')reply.result={};
  else if(method==='tools/list')reply.result={tools};
  else if(method==='tools/call'&&Object.hasOwn(actions,params?.name)&&!Object.keys(params.arguments||{}).length){
    try{
      const text=await control(actions[params.name]);
      reply.result={content:[{type:'text',text}]};
    }catch(error){reply.result={isError:true,content:[{type:'text',text:error.message}]};}
  }else if(method==='tools/call')reply.error={code:-32602,message:'Unknown tool or unexpected arguments'};
  else reply.error={code:-32601,message:'Method not found'};
  send(reply);
}
