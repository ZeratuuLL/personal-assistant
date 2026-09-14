'use strict';
const sites={marriott:'https://www.marriott.com/*',hyatt:'https://www.hyatt.com/*'};
const status=document.getElementById('status');
async function update(){
 for(const [source,origin] of Object.entries(sites)){
  const button=document.getElementById(source),granted=await chrome.permissions.contains({origins:[origin]});
  button.disabled=granted;button.textContent=granted?source[0].toUpperCase()+source.slice(1)+' allowed':'Allow '+source[0].toUpperCase()+source.slice(1);
 }
}
for(const [source,origin] of Object.entries(sites))document.getElementById(source).addEventListener('click',async()=>{
 try{const granted=await chrome.permissions.request({origins:[origin]});status.textContent=granted?'Site access allowed. The assistant can continue your hotel request.':'Site access was not granted.';await update();}
 catch{status.textContent='Chrome could not grant access. Check the extension’s site permissions.';}
});
document.getElementById('close').addEventListener('click',()=>window.close());
void update();
