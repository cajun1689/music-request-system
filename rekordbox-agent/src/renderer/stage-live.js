// Live surface model. Rehearsal simulates pad states only. The XT owns all real timers.
(function(root){
 const effects={orbit:"motion",snake:"motion",rails:"motion",kick:"dimmer",backbeat:"dimmer",
   runner:"bar",echo:"bar",edgeoff:"bar"};
 for(let n=13;n<=20;n++)effects['ink'+n]="color";
 const names={thin:"Strip back",rise:"Build",impact:"Drop"};
 const fromMode={BUILD:"rise",DROP:"impact",BREAKDOWN:"thin"};
 const nextLook=n=>n===24?13:n+1;
 const read=(info)=>{
  const [look,mode,motion,dimmer,color,bar,black,burst,bpm]=info.split(",");
  return {look:+look,mode:fromMode[mode]||"",auto:mode==="CYCLE",tracks:mode==="TRACKS",bpm:+bpm,
   motion:({6:"orbit",7:"snake",4:"rails"})[motion]||"",dimmer:({10:"kick",3:"backbeat"})[dimmer]||"",
   color:+color>=13?"ink"+color:"",bar:({2:"runner",8:"echo",1:"edgeoff"})[bar]||"",
   fx:+black?"down":+burst?"blast":""};
 };
 function initial(){return {look:0,mode:"",motion:"",dimmer:"",bar:"",color:"",fx:"",auto:false,bpm:90};}
 function model(render){
  let state=initial(),saved,transition,cycle;
  const clearSection=()=>{clearTimeout(transition);clearTimeout(cycle);saved=null;};
  function schedule(){
   clearTimeout(cycle);
   if(state.auto&&!state.mode)cycle=setTimeout(()=>{
    state.look=nextLook(state.look);state.motion=state.dimmer="";schedule();render();
   },32*60000/state.bpm);
  }
  function back(){
   if(saved)state={...saved,fx:state.fx};
   clearSection();schedule();
  }
  function section(op){
   if(state.mode===op){back();return;}
   if(!saved)saved={...state};clearTimeout(transition);clearTimeout(cycle);
   Object.assign(state,{look:({thin:8,rise:9,impact:10})[op],motion:"",dimmer:"",color:"",bar:"",auto:false,mode:op});
   if(op!=="thin")transition=setTimeout(()=>{
    if(op==="rise")section("impact");else back();
    render();
   },16*60000/state.bpm);
  }
  function apply(op){
   if(op==="peak"||op==="downshift"){
    clearSection();
    state={...initial(),bpm:state.bpm,fx:state.fx,auto:state.auto,tracks:!state.auto,look:op==="peak"?13:1};
    schedule();return true;
   }
   if(op==="resume"){back();return true;}
   if(op==="base"){back();state={...initial(),look:state.look};clearSection();return true;}
   if(op.startsWith("look")||op.startsWith("high")){
    clearSection();Object.assign(state,{mode:"",tracks:false,look:+op.slice(4)+(op.startsWith("high")?12:0),motion:"",dimmer:"",auto:false});return true;
   }
   if(names[op]){section(op);return true;}
   if(state.mode)return false;
   if(op==="next"){
    clearSection();state.look=nextLook(state.look);state.motion=state.dimmer="";state.auto=false;state.tracks=false;
   }
   if(op==="auto"){state.auto=!state.auto;state.tracks=false;if(!state.look)state.look=1;schedule();}
   const key=effects[op];
   if(key){
    state[key]=state[key]===op?"":op;
    if(key==="dimmer"||key==="motion"){state.auto=false;schedule();}
   }
   if(op==="follow"||op==="color")state.color="";
   if(op==="barauto"||op==="bar")state.bar="";
   if(op==="move"||op==="pulse"){state[op==="move"?"motion":"dimmer"]="";state.auto=false;schedule();}
   return true;
  }
  return {reset(){clearSection();state=initial();}, get:()=>state, apply,
   active(op){return op==="look"+(state.look>12?state.look-12:state.look)||op===state.mode||op===state.fx||
    (op==="auto"&&state.auto)||(effects[op]&&state[effects[op]]===op);},
   sync(info){clearSection();state=read(info);},setFx(fx){state.fx=fx;}};
 }
 const api={model,names,read,effects};
 if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.LiveSurface=api;
})(typeof window==="undefined"?{}:window);
