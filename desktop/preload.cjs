const {contextBridge,ipcRenderer,webUtils}=require('electron');
contextBridge.exposeInMainWorld('jarvis',{
  intelligence:()=>ipcRenderer.invoke('intelligence'),
  agentStatus:()=>ipcRenderer.invoke('agentStatus'),
  budget:()=>ipcRenderer.invoke('budget'),
  liveKey:(action,key,workspace)=>ipcRenderer.invoke('liveKey',action,key,workspace),
  metrics:()=>ipcRenderer.invoke('metrics'),
  bootMemory:async()=>({...await ipcRenderer.invoke('bootMemory'),isolated:process.sandboxed===true&&process.contextIsolated===true}),
  folders:(action,value)=>{if(action==='drop'){try{value=webUtils.getPathForFile(value);}catch{return Promise.resolve({items:[],error:'폴더를 놓아 주세요.'});}}return ipcRenderer.invoke('folders',action,value);},
  action: (name,detail)=>ipcRenderer.send('action',name,detail),
  request:(task,data)=>ipcRenderer.invoke('request',task,data),
  listen:(event,listener)=>{
    if(['work','status','mode','delta','continuing','closing','notice','permission','route','emergency','shortcut','reminder'].includes(event))
      ipcRenderer.on(event,(_, ...args)=>listener(...args));
  }
});
