(async()=>{
 const url=new URL(location.href),nonce=url.searchParams.get('nonce');
 const status=document.getElementById('status'),connect=document.getElementById('connect'),cancel=document.getElementById('cancel');
 if(window!==window.top||url.origin!==new URL(chrome.runtime.getURL('connect.html')).origin||url.pathname!=='/connect.html'||[...url.searchParams.keys()].join(',')!=='nonce'||!/^[a-f0-9]{64}$/.test(nonce??''))throw new Error('invalid-request');
 const request=await chrome.runtime.sendMessage({type:'hotel-confirmation-ready',nonce});
 if(!request||!['hilton','ihg'].includes(request.source)||!/^[a-z0-9_-]{1,32}$/.test(request.profile)||!(request.source==='ihg'?/^•••• [a-zA-Z0-9_•-]{4}$/u:/^•••• \d{4}$/).test(request.member))throw new Error('expired-request');
 for(const field of ['source','profile','member'])document.getElementById(field).textContent=request[field];
 if(request.source==='ihg')document.getElementById('member').textContent='Signed-in IHG account';
 document.title='Connect '+(request.source==='ihg'?'IHG':'Hilton')+' account';
 document.querySelector('h1').textContent='Connect your '+(request.source==='ihg'?'IHG':'Hilton')+' account';
 status.textContent=request.source==='ihg'?'Check the signed-in IHG account in the hotel tab, then confirm.':'Confirm that this is the account you want to connect.';connect.disabled=false;cancel.disabled=false;
 const choose=async(choice)=>{connect.disabled=true;cancel.disabled=true;try{const reply=await chrome.runtime.sendMessage({type:'hotel-confirmation-choice',nonce,choice});status.textContent=reply?.accepted?'Finishing connection…':'This request has expired. Return to Personal Assistant.';}catch{status.textContent='This request has expired. Return to Personal Assistant.';}};
 connect.addEventListener('click',()=>choose('connect'),{once:true});cancel.addEventListener('click',()=>choose('cancel'),{once:true});
})().catch(()=>{document.getElementById('status').textContent='This request has expired. Return to Personal Assistant and try connecting again.';});
