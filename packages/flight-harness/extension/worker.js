importScripts('config.js','page.js');
let socket, selectedTab, heartbeat;
const badge = text => chrome.action.setBadgeText({text});
const stop = () => {
  clearInterval(heartbeat);
  const old=socket; socket=undefined;
  if(old) old.close();
};
chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || !tab.url || new URL(tab.url).origin !== 'https://www.united.com') {
    await badge('UA?'); return;
  }
  stop(); selectedTab=tab.id;
  const current=new WebSocket(BRIDGE.url);
  socket=current;
  current.onopen=()=>{
    current.send(JSON.stringify({type:'hello',token:BRIDGE.token}));
    heartbeat=setInterval(()=>{if(current.readyState===WebSocket.OPEN) current.send(JSON.stringify({type:'ping'}));},20000);
  };
  current.onclose=()=>{if(socket===current){clearInterval(heartbeat);socket=undefined;badge('OFF');}};
  current.onerror=()=>badge('OFF');
  current.onmessage=async event=>{
    let message;try{message=JSON.parse(event.data);}catch{return;}
    if(message.type==='ready'){await badge('ON');return;}
    if(message.type!=='command' || !/^[a-f0-9]{32}$/.test(message.id) ||
      !['inspect','open-login','open-search'].includes(message.operation))return;
    try {
      const tab=await chrome.tabs.get(selectedTab);
      if (!tab.url || new URL(tab.url).origin!=='https://www.united.com')throw new Error('WRONG_TAB');
      if(message.operation==='open-search'){
        await chrome.tabs.update(selectedTab,{url:'https://www.united.com/en/us/book-flight/united'});
        const deadline=Date.now()+20000;
        while(Date.now()<deadline){
          const state=await chrome.tabs.get(selectedTab);
          if(state.status==='complete')break;
          await new Promise(r=>setTimeout(r,200));
        }
      }
      const results=await chrome.scripting.executeScript({
        target:{tabId:selectedTab}, world:'ISOLATED', func:unitedPageCommand,
        args:[message.operation==='open-search'?'inspect':message.operation],
      });
      if(current.readyState===WebSocket.OPEN)
        current.send(JSON.stringify({type:'result',id:message.id,ok:true,result:results[0]?.result}));
    } catch {
      if(current.readyState===WebSocket.OPEN)
        current.send(JSON.stringify({type:'result',id:message.id,ok:false}));
    }
  };
});
chrome.tabs.onRemoved.addListener(id=>{if(id===selectedTab){stop();badge('OFF');}});
