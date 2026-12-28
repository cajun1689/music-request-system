import * as dgram from "node:dgram";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { performance } from "node:perf_hooks";
import { oscCommand, oscString, decodeOSCString, LIGHTING_COMMAND_PORT } from "./lighting-protocol";

// Explicit pairing with the booth only. No broadcast, no automatic joining.
export const STAGE_REPLY_PORT = 9151;
export const STAGE_TARGET = "10.10.1.241";
export const validAction = (op: unknown): op is string => typeof op === 'string' &&
  /^(?:(?:look|high)(?:[1-9]|1[012])|peak|downshift|bankinfo|minfo|mwhite|mblack|mkeep|mend|ink(?:1[3-9]|20)|orbit|snake|rails|backbeat|kick|runner|echo|edgeoff|base|thin|rise|impact|blast|blacktap|zone[1-6]|rate[1-4]|down|up|flash|lift|single|cancel|next|move|pulse|color|follow|bar|baroff|barauto|auto|build|resume)$/.test(op);
export function stageInterfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter(x => !x.internal && x.family === 'IPv4' &&
      /^10\.10\.1\.[1-9]\d{0,2}$/.test(x.address) && x.address !== STAGE_TARGET &&
      +x.address.split('.')[3]<255).map(x => ({name, ip:x.address})));
}
const path = "/djbridge/stage";
const results = new Set(["joined","miniok","whitehold","banks","ok","sent","blocked","held","black","return","burst","released","speed","coverage","sides","disarmed"]);
export function stageReply(data:Buffer, session:string) {
  const value = decodeOSCString(data,path);
  if (!value || !data.equals(Buffer.concat([oscString(path),oscString(",s"),oscString(value)]))) return;
  const fields=value.split("|");
  const [tag,id,n,status,rate,depth,limit,live]=fields;
  if (fields.length!==8 || tag!=='stage2' || id!==session || !/^[1-9]\d{0,8}$/.test(n) ||
    !results.has(status) || !/^[1-4]$/.test(rate) || depth!=="1" || limit!=="1") return;
  if(!/^(?:[0-9]|1[0-9]|2[0-4]),(?:HOLD|CYCLE|BUILD|DROP|BREAKDOWN|TRACKS|ARMED),(?:[0-9]|1[0-2]),(?:[0-9]|1[0-2]),(?:[0-9]|1[0-9]|20),(?:[0-9]|1[01]),[01],[01],[0-9]{1,3}$/.test(live))return;
  return {n:+n,status,rate:+rate,depth:1,limit:1,live};
}
export type StageEvent = {state:"idle"|"pairing"|"linked",reason?:string,status?:string,action?:string,rate?:number,live?:string};
type Deps = {interfaces: typeof stageInterfaces, socket:()=>dgram.Socket, now:()=>number};
const defaults:Deps = {interfaces:stageInterfaces, socket:()=>dgram.createSocket('udp4'), now:()=>performance.now()};
export class StageLink {
  private socket?: dgram.Socket;
  private timer?: NodeJS.Timeout;
  private id="";
  private ip="";
  private index=0;
  private lastAck=0;
  private lastPing=0;
  private latest=0;
  private joined=false;
  private pending = new Map<number,{op:string,at:number}>();
  private held = {down:false,flash:false};
  private generation=0;
  constructor(private notify:(event:StageEvent)=>void, private deps:Deps=defaults){}
  pair(ip:string,code:string) {
    if(this.socket || typeof code!=="string" || !/^\d{6}$/.test(code) ||
      !this.deps.interfaces().some(x=>x.ip===ip)) return false;
    const s=this.socket=this.deps.socket();
    this.ip=ip; this.id=randomBytes(16).toString("hex"); this.index=this.latest=0;
    this.lastPing=this.lastAck=this.deps.now();
    this.notify({state:"pairing"});
    s.on('error',()=>{if(this.socket===s)this.close('Network unavailable or reply port busy.');});
    s.on('message',(data,peer)=>{
      if(this.socket!==s || peer.address!==STAGE_TARGET) return;
      const reply=stageReply(data,this.id); if(!reply) return;
      const item=this.pending.get(reply.n); if(!item || this.deps.now()-item.at>1800) return;
      if ((!this.joined && (reply.status!=='joined'||item.op!=='pair')) ||
          (this.joined && reply.status==='joined')) return;
      this.pending.delete(reply.n);
      if(reply.n<=this.latest)return;
      this.latest=reply.n;
      if(reply.status==='disarmed'){this.close("XT disarmed.");return;}
      this.joined=true;this.lastAck=this.deps.now();
      if(item.op!=="ping")this.lastPing=this.lastAck-920;
      if(reply.status==="banks"&&item.op!=="bankinfo")return;
      this.notify({state:"linked",action:item.op,status:reply.status,rate:reply.rate,live:reply.live});
    });
    this.timer=setInterval(()=>this.tick(),250);
    try {
      s.bind(STAGE_REPLY_PORT,ip,()=>{if(this.socket===s)this.transmit("pair"+code);});
    } catch {this.close("Check the booth network.");return false;}
    return true;
  }
  tick() {
    if(!this.socket)return;
    const now=this.deps.now();
    if(now-this.lastAck>=3500){
      this.close(this.joined?"Lost the XT. Re-pair to continue.":"No reply. Wait for the opening to finish, then check the adapter and pairing code."); return;
    }
    for(const [i,x] of this.pending){
      if(now-x.at>=1800){
        this.pending.delete(i);
        if(this.joined && x.op!=="ping") this.notify({state:"linked",status:"missed",action:x.op});
      }
    }
    if(this.joined && now-this.lastPing>=1200){this.lastPing=now;this.transmit('ping');}
  }
  private transmit(op:string) {
    const s=this.socket;if(!s)return;
    const n=++this.index;
    const msg=oscCommand("Plugin 995 'm|"+this.id+"|"+n+"|"+this.ip+"|"+op+"'");
    this.pending.set(n,{op:op.startsWith('pair')?'pair':op,at:this.deps.now()});
    try {
      s.send(msg,LIGHTING_COMMAND_PORT,STAGE_TARGET,err=>{
        if(err&&s===this.socket)this.close("Could not reach the XT.");
      });
    } catch {this.close("Network unavailable.");}
  }
  action(op:unknown) {
    if(!this.joined||!validAction(op))return false;
    if(this.deps.now()-this.lastAck>=3500){this.close('Session expired.');return false;}
    if(op==='down'||op==='flash'){
      if(this.held[op])return false;
      this.held[op]=true;
    }
    if(op==='up'||op==='cancel')this.held.down=false;
    if(op==='lift'||op==='cancel')this.held.flash=false;
    this.transmit(op);
    // Releases may be retried, activations never are. A fresh press supersedes a retry.
    if(['up','lift','cancel','mend'].includes(op)){
      const token=this.generation;
      const index=this.index;
      setTimeout(()=>{if(token===this.generation && this.joined && this.index===index && this.pending.has(index)){
        this.pending.delete(index);this.transmit(op);
      }},95);
    }
    return true;
  }
  close(reason="Disconnected.") {
    const s=this.socket;
    this.socket=undefined;
    if(this.timer)clearInterval(this.timer);
    this.timer=undefined;
    if(s){
      if(this.joined){
        try {
          const msg=oscCommand("Plugin 995 'm|"+this.id+"|"+(++this.index)+"|"+this.ip+"|bye'");
          s.send(msg,LIGHTING_COMMAND_PORT,STAGE_TARGET,()=>{try{s.close();}catch{}});
        }catch{try{s.close();}catch{}}
      }else{try{s.close();}catch{}}
    }
    this.joined=false;this.id=this.ip="";this.pending.clear();this.generation++;
    this.held={down:false,flash:false};
    this.notify({state:"idle",reason});
  }
}
