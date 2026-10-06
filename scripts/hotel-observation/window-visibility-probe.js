(()=>{
  let attempts=0,timer;
  const send=()=>{
    if(++attempts>50){clearInterval(timer);return;}
    const visibility=document.visibilityState==='visible'?'visible':'hidden';
    chrome.runtime.sendMessage({type:'hotel-window-visibility-probe-v1',version:1,visibility,hidden:document.hidden===true}).then(answer=>{if(answer===true)clearInterval(timer);}).catch(()=>{});
  };
  send();timer=setInterval(send,50);
})();
