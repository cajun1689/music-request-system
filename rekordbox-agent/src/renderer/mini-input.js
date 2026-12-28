'use strict'
// Input-only console. There is deliberately no transport for DMX or effects here.
const MiniCheck=(()=>{
 const buttons=Object.freeze([
  {note:56,name:'Pair',addresses:[381]},
  {note:57,name:'Single 1',addresses:[382]},
  {note:58,name:'Single 2',addresses:[383]},
  {note:0,name:'White',addresses:[],hold:'mwhite'},
  {note:7,name:'Blackout',addresses:[],hold:'mblack'}
 ])
 function matches(port){
  if(!port||port.type!=='input'||port.state!=='connected')return false
  const name=String(port.name||'').toLowerCase().replace(/\s+/g,' ').trim()
  return /^(akai (professional )?)?apc ?mini( (midi |port )?(0|1))?$/.test(name)
 }
 function input(receive){
  let held=new Set()
  function clear(){held.clear();receive([])}
  function message(bytes){
   if(bytes?.length!==3)return
   const [s,k,v]=bytes
   if(s!==144&&s!==128||v>127||v<0||!Number.isInteger(v))return
   const pad=buttons.find(p=>p.note===k)
   if(!pad)return
   const down=s===144&&v>0
   if(held.has(k)===down)return
   if(down)held.add(k);else held.delete(k)
   receive(buttons.filter(p=>held.has(p.note)))
  }
  return {message,clear}
 }
 return {buttons,matches,input}
})()
if(typeof module==='object')module.exports=MiniCheck
