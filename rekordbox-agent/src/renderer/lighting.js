(function () {
  const bridge = window.bridge;
  const el = (id) => document.getElementById(id);
  if (!bridge || !bridge.getLightingStatus) return;
  let state = null;
  let pending = false;
  let revision = 0;
  let actionError = null;
  const builds = { runway: 'Runway', mirror: 'Mirror', cascade: 'Cascade' };
  const adapter = el('booth-adapter');
  let loadingAdapters = false;
  let selectedAdapter = '';
  function showAdapters(list) {
    adapter.replaceChildren(new Option('Automatic', ''));
    for (const row of list.choices) adapter.add(new Option(row.label, row.value));
    if (list.selected === 'unavailable') {
      const missing = new Option('Saved adapter unavailable', 'unavailable');
      missing.disabled = true;
      adapter.add(missing);
    }
    selectedAdapter = list.selected;
    adapter.value = selectedAdapter;
  }
  if (bridge.getBoothAdapters && bridge.saveBoothAdapter) {
    const settings = el('lighting-settings');
    settings.addEventListener('toggle', async () => {
      if (!settings.open || loadingAdapters || pending) return;
      loadingAdapters = true;
      adapter.disabled = true;
      try { showAdapters(await bridge.getBoothAdapters()); }
      catch (error) { actionError = error.message || String(error); }
      finally { loadingAdapters = false; if (state) update(state); }
    });
    adapter.addEventListener('change', () => {
      if (adapter.disabled) return;
      const choice = adapter.value;
      return action(async () => {
        try { showAdapters(await bridge.saveBoothAdapter(choice)); }
        catch (error) { adapter.value = selectedAdapter; throw error; }
      });
    });
  }
  function update(s) {
    if (!s) return;
    state = s;
    el('lighting-enabled').checked = s.enabled && !s.guest;
    const host = s.state === 'ready' && !s.guest && s.enabled;
    const joining = !s.enabled || s.state === 'standby';
    const sharing = s.sharing === 'active' || s.sharing === 'waiting';
    el('lighting-share-row').style.display = host || joining || s.guest ? 'flex' : 'none';
    el('lighting-share').style.display = host ? '' : 'none';
    el('lighting-share').disabled = pending || !s.sharing;
    el('lighting-share').textContent = sharing ? 'End Sharing' : 'Share Lights';
    el('lighting-invite').textContent = host && s.sharing === 'waiting' ? s.inviteCode || '' : '';
    el('lighting-code').style.display = joining ? '' : 'none';
    el('lighting-join').style.display = joining || s.guest ? '' : 'none';
    el('lighting-join').textContent = s.guest ? 'Leave Lights' : 'Join Lights';
    el('lighting-join').disabled = pending;
    el('lighting-share-detail').textContent = s.guest ? 'Shared controls · Music and fog stay with the DJ.'
      : joining ? 'Second operator? Enter the code from Share Lights on the music DJ’s Mac.'
      : !host ? '' : s.sharing === 'active' ? 'Two operators connected · This Mac supplies the music.'
      : s.sharing === 'waiting' ? 'One use within 90 seconds. Enter this code on the second Mac.'
      : s.sharing ? 'Invite one other operator to run lights with you.' : 'Waiting for booth sharing support.';
    adapter.disabled = pending || loadingAdapters || s.enabled;
    const names = { off: 'Off', searching: 'Finding MA', standby: 'Other DJ controls', ready: 'Connected', migration: 'Setup needed', error: 'Needs attention' };
    el('lighting-state').textContent = s.guest ? 'Shared lights' : names[s.state] || s.state;
    el('lighting-state').className = 'status-badge ' + (s.state === 'ready' ? 'connected' : 'idle');
    const lines = [];
    const discoActive = s.state === 'ready' && s.disco === 'active';
    const build = s.state === 'ready' && builds[s.buildup];
    const tempoReady = s.bpm >= 30 && s.bpm <= 225;
    const buildButton = el('lighting-buildup');
    buildButton.disabled = pending || !s.enabled || s.state !== 'ready' || s.buildup !== 'ready' ||
      s.opening || discoActive || !tempoReady;
    buildButton.textContent = build || 'Build Up';
    buildButton.className = build ? 'btn secondary active' : 'btn secondary';
    const buildStatus = el('lighting-build-status');
    let hint = '32 beats, then hold. Press Start Club Night to return.';
    if (build) hint = 'Press Resume on the drop to bring back the previous look.';
    else if (s.state === 'ready' && s.buildup === 'unavailable') hint = 'Install Build Up on the booth MA.';
    else if (s.state === 'ready' && (s.buildup === 'idle' || s.opening || discoActive)) hint = 'Available during Club Night after the opening.';
    else if (s.state === 'ready' && !tempoReady) hint = 'Waiting for live A9 or CDJ tempo.';
    if (buildStatus.textContent !== hint) buildStatus.textContent = hint;
    const discoMessage = discoActive ? 'Disco Ball is on. Start Club Night resumes the previous movement without the opening.'
      : s.state === 'ready' && s.disco === 'unavailable' ? 'Disco Ball needs the updated booth MA show.' : '';
    const discoStatus = el('lighting-disco-status');
    if (discoStatus.textContent !== discoMessage) discoStatus.textContent = discoMessage;
    if (!s.enabled) lines.push('Off. No lighting connectors running.');
    if (s.address) lines.push('MA: ' + s.address);
    if (s.state === 'standby') lines.push('Music from ' + (s.owner || 'another DJ') + '. Join with a code or wait for handoff.');
    if (s.state === 'migration') lines.push('Standalone helpers found. Use Bridge connectors after the booth setup is verified; backups are kept.');
    if (s.state === 'ready') {
      lines.push(s.bpm ? s.bpm.toFixed(1) + ' BPM · ' + s.tempoSource : 'Waiting for fresh A9 / CDJ tempo');
      for (const d of s.deckReadout || []) {
        const fader = s.a9USB && d.fader != null ? Math.round(100 * d.fader / 127) + '%' : 'unknown';
        const air = !s.a9Fresh || d.onAir == null ? 'Air unknown' : d.onAir ? 'On air' : 'Off air';
        const deck = d.playing == null ? 'unknown' :
          (d.playing ? 'playing' : 'idle') + (d.identified ? ' · ID OK' : ' · ID unknown');
        lines.push('CH ' + d.channel + ' · Fader ' + fader + ' · ' + air + ' · CDJ ' + d.player + ' ' + deck);
      }
      if (s.opening) lines.push('30-second opening: movers only, white phased pulses and wide slow movement. Normal club automation follows.');
      if (build) lines.push('Build Up · ' + build + ' · Previous look held');
      else lines.push('Track colors: ' + (s.colors ? 'On' : 'Manual') + ' · Rotation: ' + (s.timer ? 'On' : 'Off'));
      if (s.lastTrack) lines.push('Last track change: ' + s.lastTrack);
    }
    if (!lines.length) lines.push(s.enabled ? 'Waiting for the booth MA. No club look has been started.' : 'Off. No lighting connectors running.');
    el('lighting-detail').textContent = lines.join('\n');
    el('lighting-remote').disabled = pending || !s.address;
    el('lighting-start').disabled = pending || (s.enabled && s.state !== 'ready');
    el('lighting-start').textContent = build || discoActive ? 'Start Club Night · Resume' : 'Start Club Night';
    el('lighting-disco').disabled = pending || !!build || !s.enabled || s.state !== 'ready' || s.opening || s.disco !== 'ready';
    el('lighting-disco').textContent = discoActive ? 'Disco Ball · On' : 'Disco Ball';
    el('lighting-disco').className = discoActive ? 'btn secondary active' : 'btn secondary';
    const hasBank = s.clubBank === 'first' || s.clubBank === 'peak';
    const bankReady = !pending && s.enabled && s.state === 'ready' && !s.opening && !discoActive && !build && hasBank;
    for (const [id, bank] of [['downshift','first'],['peak','peak']]) {
      const button = el('lighting-' + id);
      button.disabled = !bankReady;
      button.className = 'btn secondary' + (s.clubBank === bank ? ' bank-on' : '');
    }
    if (s.state === 'ready' && s.clubBank === 'unsupported') el('lighting-build-status').textContent += ' Update the booth show for both banks.';
    el('lighting-early-clean').disabled = el('lighting-start').disabled;
    el('lighting-stop').disabled = s.enabled && s.state === 'standby';
    el('lighting-fog').disabled = pending || !!s.guest || (s.enabled && !['ready', 'migration'].includes(s.state));
    el('lighting-white').disabled = pending || (s.enabled && !['ready', 'migration'].includes(s.state));
    el('lighting-enabled').disabled = pending || !!s.guest;
    el('lighting-find').disabled = pending || !!s.guest;
    el('lighting-migrate').disabled = pending;
    el('lighting-normal').disabled = pending;
    el('lighting-normal').style.display = s.opening && s.state === 'ready' ? 'inline-flex' : 'none';
    el('lighting-migrate').style.display = s.state === 'migration' ? 'inline-flex' : 'none';
    const error = actionError || s.error;
    el('lighting-error').textContent = error || '';
    el('lighting-error').style.display = error ? 'block' : 'none';
  }
  async function action(fn, interrupt = false, feedback = '') {
    if (pending && !interrupt) return;
    const mine = ++revision;
    el('lighting-action-feedback').textContent = '';
    actionError = null;
    pending = true; if (state) update(state);
    let failure = null;
    try {
      const result = await fn();
      if (result && mine === revision) {
        state = result;
        el('lighting-action-feedback').textContent = feedback;
      }
    }
    catch (error) { failure = error.message || String(error); }
    finally {
      if (mine !== revision) return;
      actionError = failure;
      pending = false; if (state) update(state);
      if (failure) { el('lighting-error').textContent = failure; el('lighting-error').style.display = 'block'; }
    }
  }
  bridge.onLightingStatus(update);
  bridge.getLightingStatus().then(update);
  el('lighting-share').addEventListener('click', () => action(() => bridge.shareLights(state.sharing === 'ready')));
  el('lighting-join').addEventListener('click', () => action(async () => {
    if (state.guest) return bridge.setLightingEnabled(false);
    const code = el('lighting-code').value.trim();
    el('lighting-code').value = '';
    return bridge.joinLights(code);
  }));
  el('lighting-enabled').addEventListener('change', function () { const enabled = this.checked; action(() => bridge.setLightingEnabled(enabled)); });
  el('lighting-find').addEventListener('click', () => action(() => bridge.findLighting(el('lighting-address').value)));
  el('lighting-start').addEventListener('click', () => action(() =>
    state && builds[state.buildup] ? bridge.resumeBuildUp() : bridge.startClubNight()));
  el('lighting-downshift').addEventListener('click', () => action(() => bridge.bringItDown()));
  el('lighting-peak').addEventListener('click', () => action(() => bridge.peakTime()));
  el('lighting-buildup').addEventListener('click', () => action(() => bridge.buildUp()));
  el('lighting-disco').addEventListener('click', () => action(() => bridge.discoBall()));
  el('lighting-stop').addEventListener('click', () => action(() => bridge.stopClubShow(), true));
  el('lighting-fog').addEventListener('click', () => action(() => bridge.fogBurst(), false, 'Booth accepted the 30s burst.'));
  el('lighting-early-clean').addEventListener('click', () => action(() => bridge.startEarlyClean(), false, 'Booth started Early Clean.'));
  el('lighting-white').addEventListener('click', () => action(() => bridge.whiteOnly()));
  el('lighting-remote').addEventListener('click', () => action(() => bridge.openLightingRemote()));
  el('lighting-normal').addEventListener('click', () => action(() => bridge.finishLightingOpening()));
  el('lighting-migrate').addEventListener('click', () => action(() => bridge.migrateLighting()));
})();

document.getElementById("open-stage")?.addEventListener("click", async () => {
  try { await window.bridge.openStage(); }
  catch { document.getElementById("lighting-action-feedback").textContent = "Could not open Live FX. Reopen DJ Bridge to try again."; }
});
