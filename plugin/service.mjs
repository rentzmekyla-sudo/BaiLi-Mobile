import path from 'node:path';
import {start} from './pc/bridge.mjs';
import {locateCodex} from './pc/windows.mjs';
if(!process.env.LOCALAPPDATA)throw Error('需要 Windows 本机应用数据目录。');
process.env.BAILI_JOB='1';
const service=await start({directory:path.join(process.env.LOCALAPPDATA,'Baili'),cli:locateCodex()});
for(const signal of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'])process.once(signal,()=>service.close());
