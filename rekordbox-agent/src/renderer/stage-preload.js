const { contextBridge, ipcRenderer: ipc }=require('electron');
contextBridge.exposeInMainWorld('stageAPI',{
  midi:()=>ipc.invoke('stage:midi'),
  adapters:()=>ipc.invoke('stage:adapters'),
  pair:(ip,pin)=>ipc.invoke('stage:pair',ip,pin),
  action:name=>ipc.invoke('stage:action',name),
  leave:()=>ipc.invoke('stage:leave'),
  listen:fn=>ipc.on('stage:event',(_e,data)=>fn(data))
});
