(function () {
  const bridge = window.bridge;
  if (!bridge || !bridge.getEQCheck) return;
  const el = id => document.getElementById(id);
  const toggle = el('eq-toggle');
  const detail = el('eq-detail');
  let lighting = null, state = null, pending = false, failure = '';
  function render() {
    if (!state || !lighting) return;
    toggle.disabled = pending || (lighting.enabled && !state.running);
    toggle.textContent = state.running ? 'End check' : 'Check EQ';
    el('eq-panel').hidden = !state.running;
    detail.textContent = failure || (lighting.enabled
      ? 'USB check is available with Music connectors off. On-air EQ appears above while sending.'
      : state.running && state.connected
        ? 'Keep the faders down. Turn all six knobs and return them to noon.'
        : state.detail || 'Check both channels for two minutes without sending data.');
    const values = state.values;
    let detected = 0, centered = 0;
    for (let i = 0; i < 6; i++) {
      const v = values[i];
      const known = state.connected && Number.isInteger(v) && v >= 0 && v <= 127;
      const neutral = known && Math.abs(v - 64) <= 3;
      const cell = el('eq-' + i);
      cell.textContent = known ? String(v) : '—';
      cell.className = !known ? 'unknown' : neutral ? 'centered' : '';
      if (known) detected++;
      if (neutral) centered++;
    }
    el('eq-count').textContent = detected + ' of 6 detected  ·  ' + centered + ' centered  ·  Center 61–67';
  }
  function update(value) { if (value) { state = value; failure = ''; render(); } }
  function updateLighting(value) { lighting = value; render(); }
  function report(e) { failure = e.message || String(e); detail.textContent = failure; }
  toggle.addEventListener('click', async () => {
    if (!state || pending || toggle.disabled) return;
    pending = true;
    render();
    try { update(await bridge.setEQCheck(!state.running)); }
    catch (e) { report(e); }
    finally { pending = false; render(); }
  });
  bridge.onLightingStatus(updateLighting);
  bridge.onEQCheck(update);
  bridge.getLightingStatus().then(s => { if (!lighting) updateLighting(s); }).catch(report);
  bridge.getEQCheck().then(s => { if (!state) update(s); }).catch(report);
})();
