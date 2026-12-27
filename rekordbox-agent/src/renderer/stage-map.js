// APC40 mkII in its normal USB mode. The grid counts upward from bottom left.
(function(root) {
  "use strict";
  const looks = ["Afterglow","Tidal Glass","Backbeat","Night Train","Cross Talk","Halo","Sidewinder","Undertow","Voltage","Breakwater","Solar","Last Light"];
  const peakLooks = ["Jetstream", "Pink Noise", "Blue Steel", "Fireline", "Switchback", "Prism Run", "Neon Tide", "Hot Circuit", "Split Rail", "Whitecap", "Rush Hour", "Supernova"];
  const colors = ["#ffab73","#46ddcb","#fc6b93","#ff893e","#e987ef","#72a7ff","#bd88ff","#7586c8","#fd7358","#85ddff","#f5bc54","#dccda2"];
  const leds=[9,33,57,60,53,41,49,43,5,37,13,105];
  const rates=["4 beats","2 beats","1 beat","2 Hz"];
  const groups=["Sides","+ COB","+ PARs","+ Bar","+ Movers","+ Pixels"];
  // Reach the most time-sensitive controls without changing banks.
  const grid=[1,2,3,4,5,6,11,12].map(n=>["look"+n,looks[n-1],colors[n-1],leds[n-1]]).concat([
    ["ink13","Petrol","#4fcbbd",33],["ink14","Deep Space","#648afa",45],
    ["ink15","Arcade","#e98fff",53],["ink16","Prism","#fc8ebb",57],
    ["ink17","Tropical","#a6db57",17],["ink18","Sunset","#ff974b",9],
    ["ink19","Inferno","#ff6053",5],["ink20","Ruby Jade","#49dfa4",25],
    ["next","Next look"],["auto","Cycle / 32"],["move","Next move"],["pulse","Next pulse"],
    ["color","Next color"],["follow","Auto color"],["bar","Next bar FX"],["barauto","Bar auto"],
    ["orbit","Orbit","#67baff",41],["snake","S-curve","#67baff",41],["rails","Train","#67baff",41],
    ["backbeat","Offbeat","#c5a2fd",49],["kick","Kick","#c5a2fd",49],
    ["runner","Runner","#66d5bf",29],["echo","Echo","#66d5bf",29],["edgeoff","Bar dark","#8297a9",43],
    ["down","Blackout","#ff707a",5],["base","Reset look","#a1b7c8",39],["thin","Strip back","#8c9cff",45],
    ["rise","Build","#ffaf53",9],["impact","Drop","#ff7650",60],["resume","Return","#5ceed0",21],
    ["single","One hit","#f6ce6f",13],["blast","Burst","#ffad49",9]
  ]);
  const pads=grid.map((row,index)=>{
    if(!row)return null;
    const [op,label,color="#a6bad1",led=39]=row;
    return {op,label,color,led,note:(4-Math.floor(index/8))*8+index%8};
  });
  // Extra looks live on the screen without stealing any physical pad.
  const extra = [7,8,9,10].map(n=>({op:"look"+n,label:looks[n-1],color:colors[n-1]}));
  const byNote = new Map(pads.filter(Boolean).map(p=>[p.note,p]));
  const byOp = new Map(pads.filter(Boolean).map(p=>[p.op,p]));
  function isAPC(name) {
    return /^(?:akai(?:professional)?)?apc40mkii(?:midi(?:in|out)?[12]?|port[12]?|[12])?$/.test(String(name||"").toLowerCase().replace(/[^a-z0-9]/g,""));
  }
  function decoder(send) {
    const held=new Set(), bins=new Map();
    return {
      input(packet) {
        if(!packet || packet.length!==3)return;
        const [status,number,value]=packet;
        if(!Number.isInteger(value)||value<0||value>127)return;
        if(status===0xb0 && (number===48||number===49)){
          const bin=Math.floor(value*(number===48?4:6)/128)+1;
          if(bins.get(number)===bin)return;
          bins.set(number,bin);send((number===48?"rate":"zone")+bin,true);return;
        }
        if(status!==0x90&&status!==0x80)return;
        const pad=byNote.get(number);
        if(!pad)return;
        if(status===0x90&&value){
          if(!held.has(number)){held.add(number);send(pad.op,true);}
        }else if(held.delete(number)){send(pad.op,false);}
      },
      clear() {held.clear();bins.clear();}
    };
  }
  const api={looks,peakLooks,pads,extra,rates,groups,isAPC,decoder,byOp};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.APCStage=api;
})(typeof window==="undefined"?{}:window);
