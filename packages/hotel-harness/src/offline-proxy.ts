import http from 'node:http';
import type {Socket} from 'node:net';

// Chrome can restore a page before DevTools offline emulation is applied. This
// preparation-only proxy is active before launch and never forwards requests.
export async function offlineProxy():Promise<{server:string;close:()=>Promise<void>}> {
 const sockets=new Set<Socket>();
 const listener=http.createServer((_request,response)=>{
  response.writeHead(503,{'Connection':'close'});response.end();
 });
 listener.on('connect',(_request,socket)=>{
  socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
 });
 listener.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 let closing:Promise<void>|undefined;
 const close=()=>closing??=(async()=>{
  for(const socket of sockets)socket.destroy();
  await new Promise<void>(resolve=>listener.close(()=>resolve()));
 })();
 try{
  await new Promise<void>((resolve,reject)=>{
   listener.once('error',reject);
   listener.listen(0,'127.0.0.1',()=>{listener.off('error',reject);resolve();});
  });
  const address=listener.address();
  if(!address||typeof address==='string')throw Error('Offline preparation listener unavailable');
  return {server:`http://127.0.0.1:${address.port}`,close};
 }catch(error){await close();throw error;}
}
