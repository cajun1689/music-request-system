// Three top pads are local input monitors. Only the bottom corners have live actions.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const button = $('midi'), panel = $('miniCheck'), status = $('miniStatus');
  const api = window.stageAPI;
  let linked=false, ready=false, lock=false, active='', timer=0, lease=0;
  const idleMessage = () => ready ? 'Bottom corners live · Hold to use, release to return.' :
    linked ? 'Input check only · Waiting for Mini support on XT.' : 'Input check only · Pair the booth XT to go live.';
  function release() {
    lease++;
    clearTimeout(timer);
    if (active && linked) api.action('mend').catch(()=>{});
    active='';
    if (device) status.textContent=idleMessage();
  }
  function hold(keys) {
    if(!keys.length){ lock=false; if(active) release(); return; }
    if (keys.length!==1 || document.hidden) {lock=true; if(active) release(); return;}
    if (active || lock) return;
    lock=true;
    if (!ready || !linked || !device) return;
    active=keys[0].hold;
    const token=++lease;
    const end=performance.now()+(active==='mwhite'?60000:4000);
    status.textContent='Waiting for XT…';
    const tick=op=>{
      if (token!==lease) return;
      if (performance.now()>=end || document.hidden || !device) return release();
      api.action(op).then(ok=>{if(!ok && token===lease)release();}).catch(()=>{if(token===lease)release();});
      timer=setTimeout(()=>tick('mkeep'),250);
    };
    tick(active);
  }
  window.MiniStage={update(e){
    linked=e.state==='linked';
    if(!linked || e.status==='joined'){ ready=false; release(); }
    if (linked && device && e.action==='bankinfo' && e.status==='banks') api.action('minfo').catch(()=>{});
    if (linked && e.action==='minfo'){
      ready=e.status==='miniok';
      if (device) status.textContent=idleMessage();
    }
    if (active && (e.action===active || e.action==='mkeep')){
      if (e.status==='blocked' || e.status==='missed') release();
      else if(e.status==='whitehold'||e.status==='black') status.textContent=active==='mwhite'?'White held · Release to return':'Blackout held · 4 second limit';
    }
  }};
  const pads = MiniCheck.input(held => {
    hold(held.filter(p=>p.hold));
    for (const pad of MiniCheck.buttons) {
      $('mini' + pad.note).classList.toggle('held', held.includes(pad));
    }
  });
  let generation = 0, access, device;
  function disconnect(message = '') {
    generation++; ready=false;
    pads.clear();
    if (access) access.onstatechange = null;
    if (device) {
      device.onmidimessage = null;
      void device.close().catch(() => {});
    }
    access = device = undefined;
    panel.hidden = !message;
    status.textContent = message;
    button.textContent = 'Check APC Mini';
    button.disabled = false;
  }

  button.onclick = async () => {
    if (device) return disconnect();
    if (button.disabled) return;
    const token = ++generation;
    panel.hidden = false;
    button.disabled = true;
    status.textContent = 'Looking for an original APC Mini…';
    try {
      if (!navigator.requestMIDIAccess) return disconnect('MIDI input unavailable.');
      if (window.stageAPI) await window.stageAPI.midi();
      if (token !== generation) return;
      const ports = await navigator.requestMIDIAccess({sysex:false});
      if (token !== generation) return;
      const candidates = Array.from(ports.inputs.values()).filter(MiniCheck.matches);
      if (candidates.length !== 1) return disconnect('Connect one original APC Mini and retry.');
      const input = candidates[0];
      device = input;
      access = ports;
      const recheck = () => {
        if (token !== generation) return;
        const matches = Array.from(ports.inputs.values()).filter(MiniCheck.matches);
        if (matches.length !== 1 || matches[0] !== input) disconnect('MIDI input changed. Reconnect manually.');
      };
      ports.onstatechange = recheck;
      await input.open();
      recheck();
      if (token !== generation) return;
      input.onmidimessage = event => {
        if (token === generation && device === input && MiniCheck.matches(input)) pads.message(event.data);
      };
      status.textContent = idleMessage();
      if(linked) api.action('minfo').catch(()=>{});
      button.textContent = 'Disconnect Mini';
      button.disabled = false;
    } catch {
      if (token === generation) disconnect('Unable to open the Mini. Check MIDI access.');
    }
  };
  window.addEventListener('blur', pads.clear);
  document.addEventListener?.('visibilitychange',()=>{ if(document.hidden) pads.clear(); });
  window.addEventListener('pagehide', () => disconnect());
})();
