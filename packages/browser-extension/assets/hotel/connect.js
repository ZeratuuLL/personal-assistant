(async()=>{
 const url=new URL(location.href),nonce=url.searchParams.get('nonce');
 const status=document.getElementById('status'),connect=document.getElementById('connect'),cancel=document.getElementById('cancel');
 if(window!==window.top||url.origin!==new URL(chrome.runtime.getURL('connect.html')).origin||url.pathname!=='/connect.html'||[...url.searchParams.keys()].join(',')!=='nonce'||!/^[a-f0-9]{32}$/.test(nonce??''))throw new Error('invalid-request');
 const request=await chrome.runtime.sendMessage({type:'hotel-confirmation-ready',nonce});
 const labels={hilton:'Hilton',ihg:'IHG',marriott:'Marriott'};
 if(!request||!Object.hasOwn(labels,request.source))throw new Error('expired-request');
 const label=labels[request.source];
 document.getElementById('source').textContent=label;
 document.title='Connect '+label+' account';
 document.querySelector('h1').textContent='Connect your '+label+' account';
 status.textContent='Check the signed-in '+label+' account in the hotel tab, then confirm.';connect.disabled=false;cancel.disabled=false;
 const choose=async(choice)=>{connect.disabled=true;cancel.disabled=true;try{const reply=await chrome.runtime.sendMessage({type:'hotel-confirmation-choice',nonce,choice});status.textContent=reply?.accepted?'Finishing connection…':'This request has expired. Return to Personal Assistant.';}catch{status.textContent='This request has expired. Return to Personal Assistant.';}};
 connect.addEventListener('click',()=>choose('connect'),{once:true});cancel.addEventListener('click',()=>choose('cancel'),{once:true});
})().catch(()=>{document.getElementById('status').textContent='This request has expired. Return to Personal Assistant and try connecting again.';});
