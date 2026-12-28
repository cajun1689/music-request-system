import { app, BrowserWindow, ipcMain, type WebContents } from "electron";
import * as path from "node:path";
import {pathToFileURL} from "node:url";
import { StageLink, stageInterfaces } from "./stage";
let win: BrowserWindow | undefined;
let installed = false;
export function openStage() {
  if(win&&!win.isDestroyed()){win.show();win.focus();return;}
  const file = (n:string)=>path.join(__dirname,"../renderer",n);
  const w = win = new BrowserWindow({
    title:"DJ Bridge · Live FX",width:1010,height:790,minWidth:790,minHeight:620,
    backgroundColor:"#101216",show:false,webPreferences:{
      partition:"stage-rehearsal",preload:file("stage-preload.js"),contextIsolation:true,
      nodeIntegration:false,sandbox:true,backgroundThrottling:false}
  });
  const wc=w.webContents;
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on('will-navigate',e=>e.preventDefault());
  // Chromium can check both MIDI permissions even when using plain MIDI.
  // Allow only the packaged, isolated panel during a manual APC Mini input check.
  const url=pathToFileURL(file("stage.html")).href;
  let requestUntil=0;
  const mayUseMIDI=(sender:WebContents|null,p:string)=>sender===wc && !wc.isDestroyed()
    && wc.getURL()===url && Date.now()<requestUntil && (p==="midi"||p==="midiSysex");
  wc.session.setPermissionCheckHandler((sender,p)=>mayUseMIDI(sender,p));
  wc.session.setPermissionRequestHandler((sender,p,allow)=>allow(mayUseMIDI(sender,p)));
  const link=new StageLink(data=>{
    if(!wc.isDestroyed()&&!w.isDestroyed())wc.send("stage:event",data);
  });
  const close=()=>link.close();
  const handlers:Record<string,(...args:any[])=>unknown>={
    midi:()=>{requestUntil=Date.now()+5000;},
    adapters:()=>stageInterfaces(), pair:(ip:string,pin:string)=>link.pair(ip,pin),
    action:(op:string)=>link.action(op), leave:close
  };
  for(const [name,fn] of Object.entries(handlers))ipcMain.handle("stage:"+name,(event,...args)=>{
    if(wc.isDestroyed()||event.sender!==wc||event.senderFrame!==wc.mainFrame)return false;
    return fn(...args);
  });
  wc.on("render-process-gone",close);
  wc.on("did-start-loading",close);
  w.on("unresponsive",close);
  w.on("close",close);
  app.on("before-quit",close);
  w.on("closed",()=>{
    app.removeListener("before-quit",close);
    for(const name in handlers)ipcMain.removeHandler("stage:"+name);
    win=undefined;
  });
  w.once("ready-to-show",()=>w.show());
  void w.loadFile(file("stage.html"));
}
export function installStage(main:()=>WebContents|undefined) {
  if(installed)return;
  installed=true;
  ipcMain.handle("open-stage",event=>{
    if(event.sender===main()&&event.senderFrame===event.sender.mainFrame)openStage();
  });
}
