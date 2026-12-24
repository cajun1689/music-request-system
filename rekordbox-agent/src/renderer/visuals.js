(function () {
  const bridge = window.bridge;
  if (!bridge || !bridge.getVisualsStatus) return;
  const el = id => document.getElementById(id);
  const address = el('visuals-address');
  const toggle = el('visuals-toggle');
  const save = el('visuals-save');
  const mac = el('visuals-mac');
  const saveMac = el('visuals-mac-save');
  const clearMac = el('visuals-mac-clear');
  const source = el('visuals-source');
  const test = el('test-scene');
  const result = el('scene-result');
  let route = null;
  let connected = true;
  let saved = '';
  let sourceIP = '';
  let savedMac = '';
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
    const automatic = !!savedMac;
    source.hidden = !ready || !sourceIP;
    source.textContent = source.hidden ? '' : 'This Mac · ' + sourceIP +
      (automatic ? '   /   Allow this adapter’s MAC in BoothLan.ini.' : '   /   Allow this IP in the Windows receiver.');
    const macChanged = mac.value.trim() !== savedMac;
    if (active || automatic) address.value = (active && current.address) || saved;
    el('visuals-address-label').textContent = automatic
      ? current.state === 'sending' ? 'Windows PC · Current IPv4' : 'Windows PC · Last known IPv4'
      : 'Windows PC · Wired IPv4';
    address.placeholder = automatic ? 'Find by MAC' : 'Enter booth IP';
    el('visuals-mac-settings').hidden = !bridge.saveBoothMac;
    el('visuals-mac-summary').textContent = 'Follow IP changes by MAC · ' +
      (macChanged ? 'Unsaved' : automatic ? 'On' : 'Off');
    el('visuals-mac-hint').textContent = active
      ? 'Stop sending before changing the receiver.'
      : 'Save the receiver’s Ethernet MAC to follow its IP changes. Clear the MAC to enter an IP manually.';
    mac.disabled = active || pending || !bridge.saveBoothMac;
    saveMac.disabled = mac.disabled || !macChanged || !mac.value.trim();
    clearMac.disabled = mac.disabled || (!automatic && !macChanged);
    clearMac.textContent = automatic ? 'Clear MAC' : 'Cancel';
    const eq = el('visuals-eq');
    eq.style.display = current.eq && mixerInput !== false ? 'block' : 'none';
    eq.textContent = current.eq && mixerInput !== false
      ? 'A9 EQ    ' + ['Low', 'Mid', 'High'].map((name, i) => name + ' ' + (current.eq[i] < 0 ? '—' : current.eq[i])).join('  ·  ')
      : '';
    el('soundcheck').hidden = !route || connected || active || automatic;
    test.disabled = !route || connected || pending || automatic || macChanged || current.state !== 'off'
      || saved !== route.destination || address.value.trim() !== saved;
    address.disabled = active || pending || automatic || macChanged;
    save.style.display = automatic ? 'none' : '';
    save.disabled = address.disabled || !bridge.saveVisualsAddress || address.value.trim() === saved;
    save.textContent = !address.value.trim() && saved ? 'Clear' : saved && address.value.trim() === saved ? 'Saved' : 'Save';
    toggle.textContent = active ? 'Stop sending' : 'Send visuals data';
    toggle.disabled = pending || (!active && (!ready || macChanged || (!automatic && !address.value.trim())));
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
    if (typeof status.savedMac === 'string' && status.savedMac !== savedMac) {
      savedMac = status.savedMac;
      mac.value = savedMac;
      edited = false;
    }
    if (typeof status.savedAddress === 'string') {
      saved = status.savedAddress;
      if (!edited) address.value = saved;
    } else if (!current && !edited && !address.value) address.value = status.address;
    current = status;
    showError(status.state === 'error' ? status.detail : '');
    render();
  }
  function lighting(status) {
    connected = !status || status.enabled !== false;
    ready = !!(status && status.enabled && !status.guest && status.state === 'ready');
    mixerInput = ready && (status.a9NetworkEQ === true || status.a9USB !== false);
    sourceIP = status && status.visualsSource;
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
      edited = false;
      showError('');
    } catch (e) { showError(e.message || String(e)); }
    finally { pending = false; render(); }
  });
  mac.addEventListener('input', () => { showError(''); render(); });
  async function setMac(value) {
    if (pending || active || mac.disabled) return;
    if (!value && !savedMac) {
      mac.value = '';
      showError('');
      render();
      return;
    }
    pending = true;
    render();
    try {
      savedMac = await bridge.saveBoothMac(value);
      mac.value = savedMac;
      edited = false;
      address.value = saved;
      showError('');
    } catch (e) { showError(e.message || String(e)); }
    finally { pending = false; render(); }
  }
  saveMac.addEventListener('click', () => { if (!saveMac.disabled) return setMac(mac.value.trim()); });
  clearMac.addEventListener('click', () => { if (!clearMac.disabled) return setMac(''); });
  toggle.addEventListener('click', async () => {
    if (pending || toggle.disabled) return;
    pending = true;
    render();
    try { update(await (active ? bridge.stopVisuals() : bridge.startVisuals(savedMac ? '' : address.value.trim()))); }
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
