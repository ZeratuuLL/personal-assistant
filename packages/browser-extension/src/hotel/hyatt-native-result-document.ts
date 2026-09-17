// Serialized read-only injection: no imported helpers or page-data export.
export function hyattNativeResultDocument(expectedHref:string):'ready'|'loading'|'untrusted' {
 try{
  const url=new URL(location.href);
  if(url.origin!=='https://www.hyatt.com'||url.username||url.password||location.href!==expectedHref)return 'untrusted';
  return document.readyState==='interactive'||document.readyState==='complete'?'ready':'loading';
 }catch{return 'untrusted';}
}
