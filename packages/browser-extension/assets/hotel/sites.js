'use strict';
const sites={ihg:'https://www.ihg.com/*',marriott:'https://www.marriott.com/*',hyatt:'https://www.hyatt.com/*'};
const status=document.getElementById('status');
const requested=new URLSearchParams(location.search).get('source');
if(requested&&Object.hasOwn(sites,requested))for(const source of Object.keys(sites))if(source!==requested)document.getElementById(source).hidden=true;
async function update(){
 for(const [source,origin] of Object.entries(sites)){
  const button=document.getElementById(source),granted=await chrome.permissions.contains({origins:[origin]});
  const label=source==='ihg'?'IHG':source[0].toUpperCase()+source.slice(1);
  button.disabled=granted;button.textContent=granted?label+' allowed':'Allow '+label;
 }
}
for(const [source,origin] of Object.entries(sites))document.getElementById(source).addEventListener('click',async()=>{
 try{const granted=await chrome.permissions.request({origins:[origin]});status.textContent=granted?'Site access allowed. The assistant can continue your hotel request.':'Site access was not granted.';void chrome.runtime.sendMessage({type:'hotel-site-permission-result',source,granted});await update();}
 catch{status.textContent='Chrome could not grant access. Check the extension’s site permissions.';}
});
document.getElementById('close').addEventListener('click',()=>window.close());
void update();
