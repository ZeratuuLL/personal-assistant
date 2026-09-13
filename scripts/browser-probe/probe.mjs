export const targets=Object.freeze([
  Object.freeze({label:'document',url:'https://www.delta.com/skymiles/login'}),
  Object.freeze({label:'page-data',url:'https://www.delta.com/content/dam/delta-applications/idp/idp-config.json'}),
]);
// No body/header reads or cookie API. Dependency injection is for local fixtures;
// the generated worker supplies only the browser's native fetch implementation.
export async function runProbe(fetcher=fetch,now=Date.now,onProgress=async()=>{}) {
  const results=[];
  for(const target of targets){
    const start=now();let result;
    try {
      const response=await fetcher(target.url,{credentials:'include',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(25000)});
      result={label:target.label,outcome:'response',status:response.status,type:response.type,redirected:response.redirected};
    }catch(error){result={label:target.label,outcome:error?.name==='TimeoutError'?'timeout':'network-error',status:0,type:'error',redirected:false};}
    results.push({...result,durationMs:Math.min(60000,Math.max(0,Math.round(now()-start)))});
    await onProgress();
  }
  return results;
}
export function validResults(value){
  const keys=['durationMs','label','outcome','redirected','status','type'];
  return Array.isArray(value)&&value.length===2&&value.every((item,index)=>
    item&&typeof item==='object'&&JSON.stringify(Object.keys(item).sort())===JSON.stringify(keys)&&
    item.label===targets[index].label&&['response','timeout','network-error'].includes(item.outcome)&&
    Number.isInteger(item.status)&&item.status>=0&&item.status<=599&&
    ['basic','cors','opaque','opaqueredirect','default','error'].includes(item.type)&&typeof item.redirected==='boolean'&&
    Number.isInteger(item.durationMs)&&item.durationMs>=0&&item.durationMs<=60000&&
    (item.outcome==='response'||(item.status===0&&item.type==='error'&&item.redirected===false)));
}
