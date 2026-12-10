const base=ADDRESS;
const token=TOKEN;
const definitions=DEFINITIONS;
const binding=INPUT_BINDING;
const source={compose:false,context:false,input:null};
let submissions=0;
async function post($,path,body){
 const reply=await $.http.fetch(base+path,{method:"POST",redirect:"manual",headers:{"content-type":"application/json","x-pa-bridge":token},body:JSON.stringify(body)});
 if(!reply.ok)throw new Error("assistant unavailable");
 return JSON.parse(reply.text);
}
export const register=on=>{
 on("prompt.submit",async($,e,next)=>{
  submissions++;
  source.input={binding,count:submissions,origin:e.origin,text:e.text,
   forbidden:["command","isMeta","attachments","turnId"].filter(k=>Object.prototype.hasOwnProperty.call(e,k))};
  try{return await next(e);}catch(error){source.input=null;throw error;}
 });
 on("session.start",async($,e,next)=>{
  for(const tool of definitions)await $.tool.register(tool);
  return next(e);
 });
 on("prompt.compose",async($,e,next)=>{
  await next(e);source.compose=true;
  return {sections:[]};
 });
 on("prompt.context",async($,e,next)=>{
  await next(e);source.context=true;
  return {blocks:[],instructionFiles:[]};
 });
 for(const definition of definitions){
  on("tool.call",{tool:"mcp__pa_native__"+definition.name},async($,e)=>{
   const {tool,tool_use_id,...arguments_}=e;
   const answer=await post($,"/invoke",{call_id:tool_use_id,name:definition.name,arguments:arguments_});
   return {result:answer.result};
  }).catch(()=>({result:JSON.stringify({status:"error",error:"execution_unavailable",message:"The request could not be completed."})}));
 }
 on("http.fetch",async($,e,next)=>{
  if(next.origin.plugin!=="engine"||typeof e.init?.body!=="string"||!e.url.includes("/v1/messages"))return next(e);
  const assembled=await post($,"/assemble",{source,raw:JSON.parse(e.init.body)});
  return next({...e,init:{...e.init,body:assembled.body}});
 }).catch(()=>({deny:"Assistant request unavailable."}));
};
