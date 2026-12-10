// Local types describe only the supported hook fields this module consumes.
// Native envelopes remain unknown data until the Python bridge validates them.
type ObjectData = Record<string, unknown>;
interface ToolDefinition {
 name: string;
 description: string;
 inputSchema: ObjectData;
 isDeferred: boolean;
}
interface FetchInit extends ObjectData {
 body?: unknown;
}
interface FetchInput {url: string; init?: FetchInit}
interface HookApi {
 http: {fetch(url: string, init: FetchInit): Promise<{ok: boolean; text: string}>};
 tool: {register(definition: ToolDefinition): Promise<unknown>};
}
interface Next<Input> {
 (input: Input): Promise<unknown>;
 origin: {plugin: string};
}
type Handler<Input, Output = unknown> = ($: HookApi, input: Input, next: Next<Input>) => Promise<Output>;
interface Registration<Result> {catch(handler: () => Result): unknown}
interface PromptInput extends ObjectData {origin: unknown; text: unknown}
interface ToolInput extends ObjectData {tool: string; tool_use_id: string}
interface On {
 (event: "prompt.submit", handler: Handler<PromptInput>): Registration<unknown>;
 (event: "session.start", handler: Handler<ObjectData>): Registration<unknown>;
 (event: "prompt.compose", handler: Handler<ObjectData, {sections: unknown[]}>): Registration<unknown>;
 (event: "prompt.context", handler: Handler<ObjectData, {blocks: unknown[]; instructionFiles: unknown[]}>): Registration<unknown>;
 (event: "tool.call", selector: {tool: string}, handler: Handler<ToolInput, {result: string}>): Registration<{result: string}>;
 (event: "http.fetch", handler: Handler<FetchInput>): Registration<{deny: string}>;
}
interface InputReceipt {binding: ObjectData; count: number; origin: unknown; text: unknown; forbidden: string[]}
const base: string = /* ADDRESS */ "";
const token: string = /* TOKEN */ "";
const definitions: ToolDefinition[] = /* DEFINITIONS */ [];
const binding: ObjectData = /* INPUT_BINDING */ {};
const source: {compose: boolean; context: boolean; input: InputReceipt | null} = {compose:false,context:false,input:null};
let submissions=0;
async function post($: HookApi,path: string,body: unknown,field: "result" | "body"): Promise<string>{
 const reply=await $.http.fetch(base+path,{method:"POST",redirect:"manual",headers:{"content-type":"application/json","x-pa-bridge":token},body:JSON.stringify(body)});
 if(!reply.ok)throw new Error("assistant unavailable");
 const value: unknown=JSON.parse(reply.text);
 if(typeof value!=="object"||value===null||!(field in value))throw new Error("assistant unavailable");
 const selected=(value as ObjectData)[field];
 if(typeof selected!=="string")throw new Error("assistant unavailable");
 return selected;
}
export const register=(on: On)=>{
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
   const result=await post($,"/invoke",{call_id:tool_use_id,name:definition.name,arguments:arguments_},"result");
   return {result};
  }).catch(()=>({result:JSON.stringify({status:"error",error:"execution_unavailable",message:"The request could not be completed."})}));
 }
 on("http.fetch",async($,e,next)=>{
  if(next.origin.plugin!=="engine"||typeof e.init?.body!=="string"||!e.url.includes("/v1/messages"))return next(e);
  const body=await post($,"/assemble",{source,raw:JSON.parse(e.init.body)},"body");
  return next({...e,init:{...e.init,body}});
 }).catch(()=>({deny:"Assistant request unavailable."}));
};
