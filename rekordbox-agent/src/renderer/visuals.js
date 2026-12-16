(function () {
  const bridge = window.bridge;
  if (!bridge || !bridge.getVisualsStatus) return;
  const el = id => document.getElementById(id);
  const address = el('visuals-address');
  const toggle = el('visuals-toggle');
  const save = el('visuals-save');
  const source = el('visuals-source');
  const test = el('test-scene');
  const result = el('scene-result');
  let route = null;
  let connected = true;
  let saved = '';
  let edited = false;
  const badge = el('visuals-state');
  const error = el('visuals-error');
  let active = false;
  let ready = false;
  let mixerInput;
  let pending = false;
  let current = null;

  function render() {
    if (!current) return;
    active = current.state === 'sending' || current.state === 'waiting';
    if (active) address.value = current.address;
    const eq = el('visuals-eq');
    eq.style.display = current.eq && mixerInput !== false ? 'block' : 'none';
    eq.textContent = current.eq && mixerInput !== false
      ? 'A9 EQ    ' + ['Low', 'Mid', 'High'].map((name, i) => name + ' ' + (current.eq[i] < 0 ? '—' : current.eq[i])).join('  ·  ')
      : '';
    el('soundcheck').hidden = !route || connected || active;
    test.disabled = !route || connected || pending || current.state !== 'off'
      || saved !== route.destination || address.value.trim() !== saved;
    address.disabled = active || pending;
    save.disabled = active || pending || !bridge.saveVisualsAddress || address.value.trim() === saved;
    save.textContent = !address.value.trim() && saved ? 'Clear' : saved && address.value.trim() === saved ? 'Saved' : 'Save';
    toggle.textContent = active ? 'Stop sending' : 'Send visuals data';
    toggle.disabled = pending || (!active && (!ready || !address.value.trim()));
    badge.textContent = { off: 'Off', waiting: 'Waiting', sending: 'Sending', error: 'Output stopped' }[current.state];
    badge.className = 'status-badge ' + (current.state === 'sending' ? 'connected' : current.state === 'error' ? 'error' : 'idle');
    el('visuals-detail').textContent = active ? current.detail : ready
      ? 'Sends available tempo and track changes. Use A9 USB for reliable knob input.'
      : 'Enable Music connectors first. Only the DJ controlling the booth MA can send visuals data.';
  }
  function showError(message) {
    error.textContent = message;
    error.style.display = message ? 'block' : 'none';
  }
  function update(status) {
    if (status.soundcheck) route = status.soundcheck;
    if (typeof status.savedAddress === 'string') {
      saved = status.savedAddress;
      if (!edited && !address.value) address.value = saved;
    } else if (!current && !edited && !address.value) address.value = status.address;
    current = status;
    showError(status.state === 'error' ? status.detail : '');
    render();
  }
  function lighting(status) {
    connected = !status || status.enabled !== false;
    ready = !!(status && status.enabled && status.state === 'ready');
    mixerInput = ready && (status.a9NetworkEQ === true || status.a9USB !== false);
    source.hidden = !ready || !status.visualsSource;
    source.textContent = source.hidden ? '' : 'This Mac · ' + status.visualsSource + '   /   Allow this IP in the Windows receiver.';
    render();
  }
  address.addEventListener('input', () => { edited = true; showError(''); render(); });
  save.addEventListener('click', async () => {
    if (pending || active || save.disabled) return;
    pending = true;
    render();
    try {
      saved = await bridge.saveVisualsAddress(address.value.trim());
      address.value = saved;
      showError('');
    } catch (e) { showError(e.message || String(e)); }
    finally { pending = false; render(); }
  });
  toggle.addEventListener('click', async () => {
    if (pending || toggle.disabled) return;
    pending = true;
    render();
    try { update(await (active ? bridge.stopVisuals() : bridge.startVisuals(address.value.trim()))); }
    catch (e) { showError(e.message || String(e)); }
    finally { pending = false; render(); }
  });
  test.addEventListener('click', async () => {
    if (test.disabled || pending || !route) return;
    pending = true;
    showError('');
    result.textContent = '';
    render();
    try {
      if (await bridge.checkVisualScene()) result.textContent = 'Test sent. Check that Scenes increased by one on the Windows PC.';
    } catch (e) { showError(e.message || String(e)); }
    finally { pending = false; render(); }
  });
  bridge.onLightingStatus(lighting);
  bridge.onVisualsStatus(update);
  bridge.getLightingStatus().then(lighting).catch(e => showError(e.message));
  bridge.getVisualsStatus().then(update).catch(e => showError(e.message));
})();
