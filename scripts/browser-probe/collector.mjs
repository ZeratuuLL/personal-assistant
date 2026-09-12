import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {validResults} from './probe.mjs';
export async function createCollector(token,onRejection=()=>{}) {
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid probe token');
  let port,settled=false,resolveResult;
  const rejected=new Set();
  const result=new Promise(resolve=>{resolveResult=resolve;});
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    const reply=(status)=>{res.writeHead(status);res.end();};
    const reject=(status,category)=>{if(!rejected.has(category)){rejected.add(category);onRejection(category);}return reply(status);};
    const origin=req.headers.origin;
    if(req.headers.host!==`127.0.0.1:${port}`)return reject(403,'host');
    if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin??''))return reject(403,'origin');
    if(req.url!=='/result')return reject(403,'path');
    if(req.method==='OPTIONS'){
      const headers=(req.headers['access-control-request-headers']??'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
      if(req.headers['access-control-request-method']!=='POST'||headers.some(h=>!['authorization','content-type'].includes(h)))return reject(403,'preflight');
      res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Methods','POST');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');return reply(204);
    }
    if(req.method!=='POST')return reject(405,'method');
    const supplied=req.headers.authorization?.replace(/^Bearer /,'');
    if(!/^[a-f0-9]{64}$/.test(supplied??'')||!timingSafeEqual(Buffer.from(supplied),Buffer.from(token)))return reject(403,'token');
    res.setHeader('Access-Control-Allow-Origin',origin);
    if(settled)return reject(409,'already-received');
    try {
      const body=await new Promise(resolve=>{
        let chunks=[],size=0,done=false;
        const finish=value=>{if(!done){done=true;resolve(value);}};
        req.on('data',chunk=>{
          if(done)return;
          size+=chunk.length;
          if(size>2048){chunks=[];reject(413,'body-size');finish(undefined);return;}
          chunks.push(chunk);
        });
        req.on('end',()=>finish(Buffer.concat(chunks).toString('utf8')));
        req.on('error',()=>finish(undefined));
        req.on('aborted',()=>finish(undefined));
      });
      if(body===undefined)return;
      const parsed=JSON.parse(body);
      if(!validResults(parsed))return reject(400,'schema');
      if(settled)return reject(409,'already-received');
      settled=true;reply(204);resolveResult(parsed);
    }catch{reject(400,'json');}
  });
  server.requestTimeout=10000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  port=server.address().port;
  return {port,result,close:async()=>{if(!settled){settled=true;resolveResult(undefined);}server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
