// Availability only: the authenticated WebSocket still verifies the connection.
// Avoid failed WebSocket attempts while the per-operation local host is absent.
export async function localBridgeAvailable(address:string,fetcher:typeof fetch=fetch):Promise<boolean> {
 try {
  const url=new URL(address);
  if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/browser'||url.search||url.hash||url.username||url.password)return false;
  url.protocol='http:';
  await fetcher(url,{method:'HEAD',cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(1000)});
  return true;
 }catch{return false;}
}
