(function(){
  'use strict';
  const $=id=>document.getElementById(id), map=window.APCStage, api=window.stageAPI;
  const pads=new Map(), holders=new Map(), knobs={rate:[],zone:[]};
  let supportsBanks=false;
  const bankName=op=>({downshift:"Bring It Down",peak:"Peak Time",bankinfo:"Bank support"})[op]||
    (op?.startsWith("high")?map.peakLooks[Number(op.slice(4))-1]:"");
  const describe=op=>bankName(op)||map.byOp.get(op)?.label || map.extra.find(x=>x.op===op)?.label || op;
  let mode="idle", rate=2,zone=1,pressedFx="", coolUntil=0,blackUntil=0;
  let access,input,output,timeout,previewTick,midiGeneration=0,lastLight="";
  const live=window.LiveSurface.model(render);
  let holding=false;
  const decoder=map.decoder((op,down)=>press(op,down,"midi"));
  const announce=(title,detail)=>{$("action").textContent=title;$("info").textContent=detail;};
  function lightPads(force=false,off=false){
    if(!output||(!$("led").checked&&!off))return;
    const key=JSON.stringify(live.get());
    if(lastLight===key&&!force)return;
    lastLight=key;
    try{for(const p of map.pads)if(p){
      const lit=live.active(p.op);
      const skip=mode==="pairing";
      output.send([0x90,p.note,off||skip?0:lit?3:p.led]);
    }}catch{$("led").checked=false;}
  }
  function render(){
    const state=live.get();
    if(mode==="idle"&&!state.mode&&$("action").textContent.match(/Practice · (Build|Drop) on/))announce("Practice · Returned","Your previous layers are active again.");
    if(mode==="idle"&&state.mode==="impact"&&$("action").textContent==="Practice · Build on")announce("Practice · Drop on","Returning in 16 beats. Tap Return to exit sooner.");
    const peak=state.look>12;
    const canUse=mode==="idle"||mode==="linked"&&supportsBanks;
    for(const id of ["downshift","peak"]){
      const b=$(id);
      b.disabled=!canUse;
      b.classList.toggle("chosen",state.look>0&&peak===(id==="peak")&&!state.mode);
    }
    $("bankState").textContent=canUse?(state.mode?"Return restores the previous bank":peak?"Peak Time · 13–24 loop":"Opening set · 01–12 then Peak Time"):"Two banks need the updated XT show";
    $("now").textContent=[state.bpm?state.bpm+" BPM":"",peak?map.peakLooks[state.look-13]:map.looks[state.look-1],window.LiveSurface.names[state.mode],state.auto?"Cycle":state.tracks?"Tracks":""].filter(Boolean).join(" · ");
    $("tap").disabled=holders.has("down")||state.fx==="down"||mode==="pairing";
    $("rateLabel").textContent=map.rates[rate-1];
    $("groupLabel").textContent=mode==="idle"?["Sides only","Through COB","Through PARs","Through bar","Through movers","All linked"][zone-1]:"Sides only";
    knobs.rate.forEach((el,i)=>{el.classList.toggle("chosen",i===rate-1);el.disabled=mode==="pairing";});
    knobs.zone.forEach((el,i)=>{el.classList.toggle("chosen",i<zone);el.disabled=mode==="pairing"||(i>0&&mode!=="idle");});
    for(const [op,el] of pads){
      el.disabled=mode==="pairing"||(op.startsWith('zone')&&op!=="zone1"&&mode!=="idle");
      el.classList.toggle("chosen",Boolean(live.active(op)));
      if(op.startsWith("look")){
        const i=Number(op.slice(4)),label=(peak?map.peakLooks:map.looks)[i-1];
        el.firstChild.textContent="LOOK  "+String(peak?i+12:i).padStart(2,"0");
        if(el.lastChild)el.lastChild.textContent=label;
        el.setAttribute("aria-label",label);
      }
      if(op==="down")el.firstChild.textContent=$("tap").checked?"TAP · 4s":"HOLD · 4s";
      el.classList.toggle("pressed",holders.has(op)&&(!['blast','down'].includes(op)||pressedFx===op));
    }
    lightPads();
  }
  function stopSim(){
    clearTimeout(timeout);clearTimeout(previewTick);
    if(pressedFx==='down')blackUntil=performance.now()+1000;
    if(pressedFx==='blast'||pressedFx==='single')coolUntil=performance.now()+4000;
    pressedFx="";live.setFx("");
  }
  function practice(op){
    if(op==="blacktap")op=pressedFx==="down"?"up":"down";
    if(op==="blast"&&pressedFx==="blast")op="lift";
    if(op==="resume"||op==="base")stopSim();
    if(op==="up"||op==="lift"||op==="cancel"){
      if((op==="up"&&pressedFx!=="down")||(op==="lift"&&pressedFx!=="blast"))return;
      stopSim();announce("Released","The underlying look continues. No output sent.");return;
    }
    if(op.startsWith("rate"))rate=+op.slice(4);
    if(op.startsWith("zone"))zone=+op.slice(4);
    if(op.startsWith("rate")||op.startsWith("zone")){
      announce("Practice · "+map.rates[rate-1],map.groups.slice(0,zone).join(" ")+" · extended coverage is offline only.");return;
    }
    if(op==="down"){
      if(performance.now()<blackUntil){announce("Blackout resting","Wait one second, then press again.");return;}
      stopSim();pressedFx=op;live.setFx(op);announce("Blackout",$("tap").checked?"Tap again to return. Auto-return in about 4 seconds.":"Release the pad to return. Auto-return in about 4 seconds.");
      timeout=setTimeout(()=>{stopSim();announce("Timed return","Release the pad before using it again.");render();},4000);return;
    }
    if(pressedFx==="down"){announce("Blackout held","Release Blackout before changing looks.");return;}
    if(op==="blast"||op==="single"){
      if(pressedFx||performance.now()<coolUntil){announce("Pulse resting","Wait four seconds after the last hit, then press again.");return;}
      const start=performance.now();let count=0;pressedFx=op;live.setFx(op);
      const hit=()=>{
        if(pressedFx!==op)return;
        count++;
        announce("Rehearsal · hit "+count+(op==='single'?"":" of 4"),map.groups.slice(0,zone).join(" ")+" · simulated at 90 BPM. No lighting output.");
        const delta=[4*60000/90,2*60000/90,60000/90,500][rate-1];
        if(op==="single"||count===4||performance.now()-start+delta>=4800){
          timeout=setTimeout(()=>{stopSim();announce(count+" hit"+(count===1?"":"s")+" complete","Four-second rest. Tap Burst for a new run after the rest.");render();},160);
        }else previewTick=setTimeout(hit,delta);
      };
      hit();return;
    }
    if(!live.apply(op)){announce("Temporary effect active","Press Return first or select another look.");return;}
    const active=live.active(op), toggle=window.LiveSurface.effects[op]||window.LiveSurface.names[op]||op==="auto";
    const description={
      peak:"Start scene 13 and loop the twelve peak looks.",
      downshift:"Start scene 01 and build back up without the white intro.",
      rise:"Build for 16 beats, drop for 16, then return. Tap Drop to skip ahead.",
      impact:"Go straight to the drop for 16 beats. Tap again to return sooner.",
      thin:"Leave four beams in the dark. Tap again to restore your mix.",
      resume:"Exit the current section and release hits or blackout.",
      base:"Clear all manual layers and return to the base look.",
      auto:"Advance to the next scene every 32 beats.",barauto:"The bar follows the look.",
      follow:"The color follows the look.",orbit:"Halo movement only.",snake:"A wide S-curve across the floor.",
      rails:"A traveling beam chase.",kick:"Breathing dimmer pattern over four beats.",
      backbeat:"An offbeat pulse across the room.",runner:"A single wave runs along the bar.",
      echo:"A second level chase follows the first.",edgeoff:"Mute just the bar lights."
    }[op];
    announce("Practice · "+describe(op)+(toggle?(active?" on":" off"):""),toggle&&!active?"Previous layer restored.":description||"Rehearsal only. No lighting output.");
  }
  for(const id of ["peak","downshift"])$(id).onclick=()=>act(id);
  function act(op){
    if(op.startsWith("look")&&live.get().look>12)op="high"+op.slice(4);
    if(mode==="linked"&&!supportsBanks&&["peak","downshift"].includes(op))return;
    if(mode==="idle")practice(op);
    else if(mode==="linked"){
      if(op.startsWith("zone")&&op!=="zone1"){announce("Sides only","Wider coverage is locked on the XT.");return;}
      if(op==="up"||op==="lift"||op==="cancel")pressedFx="";
      api.action(op).then(ok=>{if(!ok&&mode==="linked")announce("Control ignored","Check XT connection and release the pad.");}).catch(()=>api.leave());
    }
    render();
  }
  function press(op,down,source){
    if(down){
      if(holders.has(op)||mode==="pairing")return;
      holders.set(op,source);
      if(op==="down"){holding=!$("tap").checked;act(holding?"down":"blacktap");}
      else act(op);
    }else if(holders.get(op)===source){
      holders.delete(op);
      if(op==="down"&&holding){holding=false;act("up");}
      render();
    }
  }
  function releaseAll(){
    holders.clear();decoder.clear();holding=false;act("cancel");
  }
  for(const p of [...map.pads,...map.extra]){
    const el=document.createElement(p?"button":"div");$(p && p.note===undefined?"extra":"pads").appendChild(el);
    if(!p){el.className="empty";continue;}
    pads.set(p.op,el);
    el.className="pad";el.dataset.op=p.op;el.style.setProperty("--c",p.color);
    const tag=document.createElement("small");
    tag.textContent=p.op.startsWith("look")?"LOOK  "+p.op.slice(4).padStart(2,"0"):
      p.op.startsWith("ink")?"COLOR":
      ({motion:"MOVE",dimmer:"PULSE",bar:"BAR FX"})[window.LiveSurface.effects[p.op]]||
      ({down:"HOLD · 4s",base:"RESET",thin:"BREAK",rise:"16 BEATS",impact:"16 BEATS",resume:"EXIT",single:"TAP",blast:"TAP · 4×"})[p.op]||"";
    el.append(tag,document.createTextNode(p.label));
    el.setAttribute("aria-label",p.label);
    if(p.op==="down"){
      el.onpointerdown=e=>{if(e.button!==0)return;el.setPointerCapture(e.pointerId);press(p.op,true,e.pointerId);};
      el.onpointerup=el.onlostpointercapture=el.onpointercancel=e=>press(p.op,false,e.pointerId);
      el.onkeydown=e=>{if([" ","Enter"].includes(e.key)){e.preventDefault();if(!e.repeat)press(p.op,true,"keys");}};
      el.onkeyup=e=>{if([" ","Enter"].includes(e.key))press(p.op,false,"keys");};
      el.onblur=()=>press(p.op,false,"keys");
      el.oncontextmenu=e=>e.preventDefault();
    }else {
      el.onkeydown=e=>{if(e.repeat&&(e.key==="Enter"||e.key===" "))e.preventDefault();};
      el.onclick=()=>act(p.op);
    }
  }
  for(const [prefix,labels,id] of [["rate",map.rates,"rates"],["zone",map.groups,"zones"]]){
    labels.forEach((label,i)=>{
      const el=document.createElement('button');el.textContent=label;
      el.onclick=()=>act(prefix+(i+1));knobs[prefix].push(el);$(id).appendChild(el);
    });
  }
  $("tap").onchange=render;
  $("clear").onclick=releaseAll;
  window.addEventListener("keydown",e=>{if(e.key==="Escape"){releaseAll();$("pair").hidden=true;}});
  window.addEventListener("blur",()=>{for(const [op,source] of holders)if(source!=="midi")press(op,false,source);});
  function detach(){
    midiGeneration++;
    if(access)access.onstatechange=null;
    if(input){input.onmidimessage=null;input.close().catch(()=>{});}
    if(output){if($("led").checked)lightPads(true,true);output.close().catch(()=>{});}
    input=output=access=null;
    $("led").disabled=true;$("led").checked=false;$("midi").textContent="Connect APC40";
    $("hint").textContent="APC40 mkII  /  top row first";
    releaseAll();
  }
  $("led").onchange=()=>lightPads(true,!$("led").checked);
  $("midi").onclick=async()=>{
    if(input){detach();announce("APC disconnected","Touch controls remain available.");return;}
    const gen=++midiGeneration;
    try{
      if(!navigator.requestMIDIAccess)throw Error("Use DJ Bridge Stage Preview for MIDI.");
      if(api)await api.midi();
      const ports=await navigator.requestMIDIAccess({sysex:false});
      if(gen!==midiGeneration)return;
      const matches=items=>Array.from(items.values()).filter(p=>p.state==="connected"&&map.isAPC(p.name));
      const devices=matches(ports.inputs);
      if(devices.length!==1)throw Error(devices.length?"Connect one APC40 mkII at a time.":"Plug the APC40 mkII into the Mac and try again.");
      const device=devices[0];await device.open();if(gen!==midiGeneration)return;
      access=ports;input=device;const outputs=matches(ports.outputs);
      if(outputs.length===1){output=outputs[0];$("led").disabled=false;}
      access.onstatechange=()=>{
        if(!input||input.state!=="connected"){
          detach();announce("APC unplugged","Release requested. Reconnect manually when ready.");
        }
      };
      input.onmidimessage=e=>{if(input===device&&gen===midiGeneration)decoder.input(e.data);};
      $("midi").textContent="Disconnect APC";$("hint").textContent="APC40 mkII connected";
      announce("APC connected", mode==="linked"?"XT control is active.":"Try a pad or either of the first two track knobs.");
    }catch(e){announce("APC unavailable",e.message);}
  };
  window.addEventListener('pagehide',()=>{detach();if(api)void api.leave();});
  if(!api){
    $("setup").hidden=true;
  }else{
    async function refresh(){
      const choices=await api.adapters();$("adapter").replaceChildren();
      if(!choices.length)$("adapter").add(new Option("No booth adapter",""));
      for(const x of choices)$("adapter").add(new Option(x.name+" · "+x.ip,x.ip));
      $("join").disabled=!choices.length;
    }
    $("scan").onclick=refresh;
    $("setup").onclick=async()=>{
      if(mode!=="idle"){await api.leave();return;}
      $("pair").hidden=!$("pair").hidden;
      if(!$("pair").hidden)await refresh();
    };
    $("join").onclick=async()=>{
      const pin=$("pin").value;$("pin").value="";
      if(!/^\d{6}$/.test(pin)||!await api.pair($("adapter").value,pin)){
        announce("Check pairing","Choose a booth adapter and enter the six digits from the XT.");return;
      }
    };
    api.listen(e=>{
      if(e.state!==mode){
        supportsBanks=false;stopSim();mode=e.state;live.reset();zone=1;rate=2;holders.clear();decoder.clear();coolUntil=blackUntil=0;
        $("status").textContent={idle:"Rehearsal",pairing:"Pairing…",linked:"XT linked"}[mode];
        document.body.classList.toggle('linked',mode==="linked");
        $("setup").textContent=mode==="idle"?"Pair XT":"Disconnect XT";$("pair").hidden=true;
        $("target").textContent=mode==="linked"?"XT · 10.10.1.241 · side hits only":mode==="idle"?"Rehearsal · no messages to MA":"Waiting for 10.10.1.241";
        if(mode==="idle")announce("Rehearsal",e.reason||"Disconnected.");
        if(mode==="pairing")announce("Checking Club Night","Lighting controls are locked until the XT replies.");
      }
      if(e.state==="linked"&&e.status==="joined"&&e.action==="pair"){
        api.action("bankinfo").catch(()=>{});
      }
      if(e.action==="bankinfo"){
        supportsBanks=e.status==="banks";
        if(!supportsBanks){render();return;}
      }
      if(e.rate)rate=e.rate;
      const before=live.get();
      if(e.live){
        live.sync(e.live);pressedFx=live.get().fx;
        if(e.status==="ok" && before.mode!==live.get().mode)announce(live.get().mode?"XT · "+window.LiveSurface.names[live.get().mode]:"XT · Returned","The active pads follow the console.");
        if(e.status==="ok" && before.fx&&!pressedFx)announce("XT · timed release","The effect finished.");
      }
      if(e.status==="joined")announce("Paired · side strobes only","Controls are live. Return exits a build or drop. Use MA Remote for track mode, pixels and gobos.");
      if(e.status==="blocked")announce("XT blocked the command","Check the master, a running look and the rest interval. Return exits a temporary effect.");
      if(e.status==="missed")announce("No confirmation for "+describe(e.action),"Check the XT. No automatic replay.");
      if(e.status==="sent")announce("XT · "+describe(e.action),"Pad lights follow the XT. Check the result in the room.");
      if(e.status==="speed"||e.status==="coverage"||e.status==="sides")announce("XT · "+map.rates[rate-1],"Side strobes only.");
      if(e.status==="black"||e.status==="burst"){
        const name=e.status==="black"?"Blackout":"Pulse";
        announce("XT · "+name,e.action==="down"?"Release to return. The XT also runs its own cutoff.":"Tap Burst or Blackout again to clear that effect, or use Release FX.");
      }
      if(e.status==="return"||e.status==="released")announce("XT · release received","The scene underneath continues.");
      render();
    });
  }
  render();
})();
