(() => {
  // --- Clinical Web Audio Alarm Synthesizer (100% Offline, No External Audio Files) ---
  class MedicalAlarmAudio {
    constructor() {
      this.ctx = null;
      this.enabled = true;
      this.mutedForAlertId = null;
      this.intervalId = null;
      this.currentType = null;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    playBeep(freq, durationMs, delayMs = 0, gainVal = 0.12) {
      if (!this.enabled) return;
      this.ensureContext();
      if (!this.ctx) return;

      const start = this.ctx.currentTime + delayMs / 1000;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(gainVal, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + durationMs / 1000);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(start);
      osc.stop(start + durationMs / 1000 + 0.02);
    }

    triggerPattern(type) {
      if (!this.enabled) return;
      if (type === 'HYPERTHERMIA') {
        // High-priority urgent triple pulse (IEC 60601 style)
        this.playBeep(880, 140, 0, 0.14);
        this.playBeep(880, 140, 180, 0.14);
        this.playBeep(1046, 180, 360, 0.15);
      } else {
        // Medium-priority hypothermia descending two-tone
        this.playBeep(660, 180, 0, 0.12);
        this.playBeep(523, 220, 230, 0.12);
      }
    }

    startAlarm(alert) {
      if (!alert || alert.status !== 'ACTIVE') {
        this.stopAlarm();
        return;
      }
      if (this.mutedForAlertId === alert.id) return;
      if (this.intervalId && this.currentType === alert.type) return;

      this.stopAlarm();
      this.currentType = alert.type;
      this.triggerPattern(alert.type);
      this.intervalId = setInterval(() => {
        if (this.enabled && this.mutedForAlertId !== alert.id) {
          this.triggerPattern(alert.type);
        }
      }, alert.type === 'HYPERTHERMIA' ? 2200 : 3000);
    }

    muteAlert(alertId) {
      this.mutedForAlertId = alertId;
      this.stopAlarm();
    }

    stopAlarm() {
      if (this.intervalId) {
        clearInterval(this.intervalId);
        this.intervalId = null;
      }
      this.currentType = null;
    }

    toggleGlobal() {
      this.enabled = !this.enabled;
      if (!this.enabled) this.stopAlarm();
      return this.enabled;
    }
  }

  const alarmAudio = new MedicalAlarmAudio();

  // Unlock WebAudio on first user interaction
  document.addEventListener('pointerdown', () => alarmAudio.ensureContext(), { once: true });

  // --- Application State ---
  const state = {
    ws: null,
    settings: { lowerThreshold: 36.5, targetTemp: 37.0, upperThreshold: 37.5, chartWindowMinutes: 15 },
    actuator: { mode: 'AUTO', pwm: 0, direction: 'IDLE', estop: false, pidDebug: {} },
    hardwareStatus: { connected: false, boardType: 'NONE', endpoint: '', lastPacketEpochMs: null },
    serialStatus: { available: false, connected: false, portPath: null },
    simulatorStatus: { enabled: true, scenario: 'NORMAL' },
    activeAlert: null,
    dismissedModalAlertId: null,
    manualDir: 'COOLING',
    manualPwm: 0
  };

  // --- DOM Elements ---
  const el = {
    alertBanner: document.getElementById('alert-banner'),
    bannerTitle: document.getElementById('banner-title'),
    bannerDetail: document.getElementById('banner-detail'),
    bannerAckBtn: document.getElementById('banner-ack-btn'),

    headerTarget: document.getElementById('header-target-temp'),
    headerSafeBand: document.getElementById('header-safe-band'),
    hwDot: document.getElementById('hw-dot'),
    hwConnText: document.getElementById('hw-conn-text'),
    hwBoardType: document.getElementById('hw-board-type'),
    hwEndpoint: document.getElementById('hw-endpoint'),
    hwLastPacket: document.getElementById('hw-last-packet'),

    audioToggleBtn: document.getElementById('audio-toggle-btn'),
    audioIcon: document.getElementById('audio-icon'),
    audioLabel: document.getElementById('audio-label'),
    themeToggleBtn: document.getElementById('theme-toggle-btn'),
    themeIcon: document.getElementById('theme-icon'),
    themeLabel: document.getElementById('theme-label'),

    tempCard: document.getElementById('temp-card'),
    thermalStateBadge: document.getElementById('thermal-state-badge'),
    chamberTempVal: document.getElementById('chamber-temp-val'),
    tempDelta: document.getElementById('temp-delta'),
    gaugeSafeZone: document.getElementById('gauge-safe-zone'),
    gaugeTargetLine: document.getElementById('gauge-target-line'),
    gaugeNeedle: document.getElementById('gauge-needle'),
    gaugeLowLabel: document.getElementById('gauge-low-label'),
    gaugeTargetLabel: document.getElementById('gauge-target-label'),
    gaugeHighLabel: document.getElementById('gauge-high-label'),

    packetCounterBadge: document.getElementById('packet-counter-badge'),
    bodyTempVal: document.getElementById('body-temp-val'),
    humidityVal: document.getElementById('humidity-val'),
    wsLinkText: document.getElementById('ws-link-text'),

    actuatorModeBadge: document.getElementById('actuator-mode-badge'),
    actuatorPwmVal: document.getElementById('actuator-pwm-val'),
    actuatorDirPill: document.getElementById('actuator-dir-pill'),
    actuatorPwmBar: document.getElementById('actuator-pwm-bar'),
    pidErr: document.getElementById('pid-err'),
    pidP: document.getElementById('pid-p'),
    pidI: document.getElementById('pid-i'),
    pidD: document.getElementById('pid-d'),

    estopIndicator: document.getElementById('estop-indicator'),
    modeAutoBtn: document.getElementById('mode-auto-btn'),
    modeManualBtn: document.getElementById('mode-manual-btn'),
    manualControls: document.getElementById('manual-controls'),
    pwmSlider: document.getElementById('pwm-slider'),
    pwmSliderReadout: document.getElementById('pwm-slider-readout'),
    estopBtn: document.getElementById('estop-btn'),
    estopResetBtn: document.getElementById('estop-reset-btn'),

    inputLower: document.getElementById('input-lower'),
    inputTarget: document.getElementById('input-target'),
    inputUpper: document.getElementById('input-upper'),
    saveThresholdsBtn: document.getElementById('save-thresholds-btn'),
    resetThresholdsBtn: document.getElementById('reset-thresholds-btn'),
    thresholdMsg: document.getElementById('threshold-msg'),

    simToggle: document.getElementById('sim-toggle'),
    simStateText: document.getElementById('sim-state-text'),
    refreshPortsBtn: document.getElementById('refresh-ports-btn'),
    serialPortSelect: document.getElementById('serial-port-select'),
    serialConnectBtn: document.getElementById('serial-connect-btn'),
    espWsUrl: document.getElementById('esp-ws-url'),

    alertTableBody: document.getElementById('alert-table-body'),
    ackAllBtn: document.getElementById('ack-all-btn'),

    alertModal: document.getElementById('alert-modal'),
    modalCard: document.getElementById('modal-card'),
    modalBadge: document.getElementById('modal-badge'),
    modalTitle: document.getElementById('modal-title'),
    modalMessage: document.getElementById('modal-message'),
    modalTemp: document.getElementById('modal-temp'),
    modalThreshold: document.getElementById('modal-threshold'),
    modalActuator: document.getElementById('modal-actuator'),
    modalAckBtn: document.getElementById('modal-ack-btn'),
    modalCloseBtn: document.getElementById('modal-close-btn'),

    toastContainer: document.getElementById('toast-container')
  };

  const chart = new window.ThermalTelemetryChart(
    document.getElementById('telemetry-chart'),
    document.getElementById('chart-tooltip')
  );

  // Set dynamic local ESP WebSocket URL hint
  el.espWsUrl.textContent = `ws://${window.location.hostname || 'localhost'}:${window.location.port || 3000}/ws?role=hardware&board=ESP32`;

  function showToast(message) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = message;
    el.toastContainer.appendChild(div);
    setTimeout(() => div.remove(), 4200);
  }

  async function api(url, method = 'GET', body = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  // --- UI Renderers ---
  function renderSettings() {
    const s = state.settings;
    el.headerTarget.textContent = `${s.targetTemp.toFixed(1)} °C`;
    el.headerSafeBand.textContent = `${s.lowerThreshold.toFixed(1)}–${s.upperThreshold.toFixed(1)} °C`;

    if (document.activeElement !== el.inputLower) el.inputLower.value = s.lowerThreshold;
    if (document.activeElement !== el.inputTarget) el.inputTarget.value = s.targetTemp;
    if (document.activeElement !== el.inputUpper) el.inputUpper.value = s.upperThreshold;

    el.gaugeLowLabel.textContent = `${s.lowerThreshold.toFixed(1)}°C`;
    el.gaugeTargetLabel.textContent = `${s.targetTemp.toFixed(1)}°C`;
    el.gaugeHighLabel.textContent = `${s.upperThreshold.toFixed(1)}°C`;

    const gaugeMin = 35.0;
    const gaugeMax = 39.0;
    const pct = (v) => Math.max(0, Math.min(100, ((v - gaugeMin) / (gaugeMax - gaugeMin)) * 100));
    const lowPct = pct(s.lowerThreshold);
    const highPct = pct(s.upperThreshold);
    el.gaugeSafeZone.style.left = `${lowPct}%`;
    el.gaugeSafeZone.style.width = `${Math.max(2, highPct - lowPct)}%`;
    el.gaugeTargetLine.style.left = `${pct(s.targetTemp)}%`;

    chart.setSettings(s);
  }

  function renderTelemetry(sample, packetCount) {
    if (!sample) return;
    el.chamberTempVal.textContent = sample.temp.toFixed(2);
    const delta = sample.temp - state.settings.targetTemp;
    el.tempDelta.textContent = `Δ ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} °C`;

    el.bodyTempVal.textContent = sample.bodyTemp !== null && sample.bodyTemp !== undefined
      ? sample.bodyTemp.toFixed(2)
      : '--.--';
    el.humidityVal.textContent = sample.humidity !== null && sample.humidity !== undefined
      ? sample.humidity.toFixed(1)
      : '--.-';

    if (typeof packetCount === 'number') {
      el.packetCounterBadge.textContent = `${packetCount} PKTS`;
    }

    // Gauge needle position
    const needlePct = Math.max(0, Math.min(100, ((sample.temp - 35.0) / 4.0) * 100));
    el.gaugeNeedle.style.left = `${needlePct}%`;

    // Thermal state classification
    el.tempCard.classList.remove('state-hypo', 'state-hyper');
    el.thermalStateBadge.classList.remove('badge-normal', 'badge-hypo', 'badge-hyper');

    if (sample.temp < state.settings.lowerThreshold) {
      el.tempCard.classList.add('state-hypo');
      el.thermalStateBadge.classList.add('badge-hypo');
      el.thermalStateBadge.textContent = 'HYPOTHERMIA';
    } else if (sample.temp > state.settings.upperThreshold) {
      el.tempCard.classList.add('state-hyper');
      el.thermalStateBadge.classList.add('badge-hyper');
      el.thermalStateBadge.textContent = 'HYPERTHERMIA';
    } else {
      el.thermalStateBadge.classList.add('badge-normal');
      el.thermalStateBadge.textContent = 'NORMOTHERMIC';
    }
  }

  function renderActuator() {
    const a = state.actuator;
    el.actuatorPwmVal.textContent = a.pwm;
    el.actuatorPwmBar.style.width = `${a.pwm}%`;

    el.actuatorModeBadge.classList.remove('badge-auto', 'badge-manual', 'badge-hyper');
    if (a.estop) {
      el.actuatorModeBadge.classList.add('badge-hyper');
      el.actuatorModeBadge.textContent = 'E-STOP';
      el.estopIndicator.className = 'badge badge-hyper';
      el.estopIndicator.textContent = 'E-STOP ACTIVE';
      el.estopResetBtn.classList.remove('hidden');
    } else if (a.mode === 'AUTO') {
      el.actuatorModeBadge.classList.add('badge-auto');
      el.actuatorModeBadge.textContent = 'AUTO PID';
      el.estopIndicator.className = 'badge badge-muted';
      el.estopIndicator.textContent = 'NORMAL';
      el.estopResetBtn.classList.add('hidden');
    } else {
      el.actuatorModeBadge.classList.add('badge-manual');
      el.actuatorModeBadge.textContent = 'MANUAL OVERRIDE';
      el.estopIndicator.className = 'badge badge-manual';
      el.estopIndicator.textContent = 'OVERRIDE';
      el.estopResetBtn.classList.add('hidden');
    }

    el.actuatorDirPill.className = `dir-pill ${a.direction.toLowerCase()}`;
    if (a.direction === 'COOLING') el.actuatorDirPill.textContent = 'COOLING FAN ACTIVE';
    else if (a.direction === 'HEATING') el.actuatorDirPill.textContent = 'HEATING AIRFLOW ACTIVE';
    else el.actuatorDirPill.textContent = 'IDLE / STANDBY';

    const dbg = a.pidDebug || {};
    el.pidErr.textContent = (dbg.error ?? 0).toFixed(2);
    el.pidP.textContent = (dbg.pTerm ?? 0).toFixed(1);
    el.pidI.textContent = (dbg.iTerm ?? 0).toFixed(1);
    el.pidD.textContent = (dbg.dTerm ?? 0).toFixed(1);

    // Sync mode toggle UI
    const isManual = a.mode === 'MANUAL';
    el.modeAutoBtn.classList.toggle('active', !isManual);
    el.modeManualBtn.classList.toggle('active', isManual);
    el.manualControls.classList.toggle('disabled', !isManual || a.estop);

    if (isManual) {
      el.pwmSlider.value = a.pwm;
      el.pwmSliderReadout.textContent = `${a.pwm}%`;
    }
  }

  function renderHardwareStatus() {
    const h = state.hardwareStatus;
    el.hwDot.className = `status-dot ${h.connected ? 'connected' : 'disconnected'}`;
    el.hwConnText.textContent = h.connected ? 'CONNECTED' : 'DISCONNECTED';
    el.hwBoardType.textContent = h.boardType || 'NONE';
    el.hwEndpoint.textContent = h.endpoint || 'Waiting for source';

    if (h.lastPacketEpochMs) {
      const ageSec = Math.max(0, Math.round((Date.now() - h.lastPacketEpochMs) / 1000));
      const tStr = new Date(h.lastPacketEpochMs).toLocaleTimeString();
      el.hwLastPacket.textContent = `Last packet: ${tStr} (${ageSec}s ago)`;
    } else {
      el.hwLastPacket.textContent = 'No packets yet';
    }
  }

  function renderSimulatorStatus() {
    const sim = state.simulatorStatus;
    el.simToggle.checked = Boolean(sim.enabled);
    el.simStateText.textContent = sim.enabled ? `ACTIVE (${sim.scenario})` : 'PAUSED';
    document.querySelectorAll('.scenario-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scenario === sim.scenario);
    });
  }

  function renderAlertState(latestSample) {
    const alert = state.activeAlert;
    if (!alert || alert.end_epoch) {
      el.alertBanner.classList.add('hidden');
      el.alertModal.classList.add('hidden');
      alarmAudio.stopAlarm();
      return;
    }

    const isHypo = alert.type === 'HYPOTHERMIA';
    const currentTemp = latestSample ? latestSample.temp : (isHypo ? alert.min_temp : alert.peak_temp);

    // Update Banner
    el.alertBanner.classList.remove('hidden', 'hypo', 'hyper');
    el.alertBanner.classList.add(isHypo ? 'hypo' : 'hyper');
    el.bannerTitle.textContent = isHypo
      ? 'HYPOTHERMIA ALERT — CHAMBER TEMPERATURE TOO LOW'
      : 'HYPERTHERMIA CRITICAL ALERT — CHAMBER TEMPERATURE TOO HIGH';
    el.bannerDetail.textContent = `Current: ${currentTemp.toFixed(2)} °C | Threshold: ${alert.threshold.toFixed(1)} °C | Status: ${alert.status}`;
    el.bannerAckBtn.textContent = alert.status === 'ACKNOWLEDGED' ? 'Alarm Acknowledged (Muted)' : 'Acknowledge / Mute Alarm';

    // Audible alarm if ACTIVE (not yet acknowledged)
    if (alert.status === 'ACTIVE') {
      alarmAudio.startAlarm(alert);
    } else {
      alarmAudio.stopAlarm();
    }

    // Pop-up Modal (if active and not manually dismissed/acknowledged)
    if (alert.status === 'ACTIVE' && state.dismissedModalAlertId !== alert.id) {
      el.alertModal.classList.remove('hidden');
      el.modalCard.classList.toggle('hypo', isHypo);
      el.modalBadge.textContent = isHypo ? 'HYPOTHERMIA WARNING' : 'HYPERTHERMIA CRITICAL';
      el.modalTitle.textContent = isHypo
        ? 'Low Chamber Temperature (< ' + alert.threshold.toFixed(1) + ' °C)'
        : 'High Chamber Temperature (> ' + alert.threshold.toFixed(1) + ' °C)';
      el.modalMessage.textContent = isHypo
        ? 'Patient chamber temperature dropped below safe normothermic threshold. Closed-loop heating airflow has been engaged.'
        : 'Patient chamber temperature exceeded safe normothermic threshold. Closed-loop cooling fan has been engaged.';
      el.modalTemp.textContent = `${currentTemp.toFixed(2)} °C`;
      el.modalThreshold.textContent = `${alert.threshold.toFixed(1)} °C`;
      el.modalActuator.textContent = `${state.actuator.direction} (${state.actuator.pwm}%)`;
    } else {
      el.alertModal.classList.add('hidden');
    }
  }

  async function refreshAlertsTable() {
    try {
      const { alerts } = await api('/api/alerts?limit=50');
      if (!alerts || alerts.length === 0) {
        el.alertTableBody.innerHTML = '<tr><td colspan="8" class="empty-cell">No thermal alerts recorded yet.</td></tr>';
        return;
      }

      el.alertTableBody.innerHTML = alerts.map((a) => {
        const typeBadge = a.type === 'HYPOTHERMIA'
          ? '<span class="badge badge-hypo">HYPOTHERMIA</span>'
          : '<span class="badge badge-hyper">HYPERTHERMIA</span>';
        const statusBadge = a.status === 'ACTIVE'
          ? '<span class="badge badge-hyper">ACTIVE</span>'
          : a.status === 'ACKNOWLEDGED'
            ? '<span class="badge badge-manual">ACKNOWLEDGED</span>'
            : '<span class="badge badge-normal">RESOLVED</span>';
        const startStr = new Date(a.start_time).toLocaleString();
        const endStr = a.end_time ? new Date(a.end_time).toLocaleTimeString() : 'Ongoing';
        const actionBtn = a.status === 'ACTIVE'
          ? `<button class="btn btn-xs btn-primary ack-row-btn" data-id="${a.id}">Acknowledge</button>`
          : '—';

        return `
          <tr>
            <td>#${a.id}</td>
            <td>${typeBadge}</td>
            <td>${startStr}</td>
            <td>${endStr}</td>
            <td>${Number(a.min_temp).toFixed(2)} / ${Number(a.peak_temp).toFixed(2)}</td>
            <td>${Number(a.threshold).toFixed(1)} °C</td>
            <td>${statusBadge}</td>
            <td>${actionBtn}</td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      console.error('Failed to fetch alerts:', err);
    }
  }

  async function loadChartHistory(minutes) {
    try {
      const data = await api(`/api/telemetry?minutes=${minutes}`);
      chart.setWindowMinutes(minutes);
      chart.setSamples(data.samples || []);
    } catch (err) {
      console.error('Failed to load telemetry history:', err);
    }
  }

  async function refreshSerialPorts() {
    try {
      const data = await api('/api/serial/ports');
      state.serialStatus = data.status;
      el.serialPortSelect.innerHTML = '';

      if (!data.available) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'SerialPort driver unavailable';
        el.serialPortSelect.appendChild(opt);
        el.serialConnectBtn.disabled = true;
        return;
      }

      if (!data.ports || data.ports.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No USB/COM ports found';
        el.serialPortSelect.appendChild(opt);
      } else {
        for (const p of data.ports) {
          const opt = document.createElement('option');
          opt.value = p.path;
          opt.textContent = `${p.path} (${p.manufacturer})`;
          if (state.serialStatus.portPath === p.path) opt.selected = true;
          el.serialPortSelect.appendChild(opt);
        }
      }
      el.serialConnectBtn.textContent = state.serialStatus.connected ? 'Disconnect' : 'Connect';
    } catch (err) {
      console.error('Serial port refresh failed:', err);
    }
  }

  // --- WebSocket Connection + Automatic Serverless HTTP Polling Fallback ---
  let pollTimer = null;
  let wsFailures = 0;
  let lastAlertKey = null;

  function applySnapshot(msg, includeSamples = false) {
    state.settings = msg.settings;
    state.actuator = msg.actuator;
    state.hardwareStatus = msg.hardwareStatus;
    state.serialStatus = msg.serialStatus;
    state.simulatorStatus = msg.simulatorStatus;

    const prevAlertId = state.activeAlert ? state.activeAlert.id : null;
    state.activeAlert = msg.activeAlert;
    const nextAlertKey = msg.activeAlert ? `${msg.activeAlert.id}:${msg.activeAlert.status}` : 'none';

    if (msg.activeAlert && msg.activeAlert.id !== prevAlertId) {
      state.dismissedModalAlertId = null;
    }

    renderSettings();
    renderActuator();
    renderHardwareStatus();
    renderSimulatorStatus();
    if (msg.latestTelemetry) renderTelemetry(msg.latestTelemetry, msg.packetCount);
    renderAlertState(msg.latestTelemetry);

    if (includeSamples && Array.isArray(msg.samples)) {
      chart.setSamples(msg.samples);
    }

    if (nextAlertKey !== lastAlertKey) {
      lastAlertKey = nextAlertKey;
      refreshAlertsTable();
    }
  }

  async function pollOnce() {
    try {
      const data = await api(`/api/poll?minutes=${chart.windowMinutes || 15}`);
      el.wsLinkText.textContent = 'Connected (HTTP Poll)';
      el.wsLinkText.className = 'text-ok';
      applySnapshot(data, true);
    } catch {
      el.wsLinkText.textContent = 'Reconnecting...';
      el.wsLinkText.className = 'text-err';
    }
  }

  function startHttpPolling() {
    if (pollTimer) return;
    pollOnce();
    refreshSerialPorts();
    pollTimer = setInterval(pollOnce, 1000);
  }

  function stopHttpPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function connectWebSocket() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?role=ui`;
    let opened = false;
    let ws;

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      startHttpPolling();
      return;
    }

    state.ws = ws;

    const fallbackTimer = setTimeout(() => {
      if (!opened) {
        startHttpPolling();
      }
    }, 1500);

    ws.onopen = () => {
      opened = true;
      wsFailures = 0;
      clearTimeout(fallbackTimer);
      stopHttpPolling();
      el.wsLinkText.textContent = 'Connected (Live)';
      el.wsLinkText.className = 'text-ok';
    };

    ws.onclose = () => {
      clearTimeout(fallbackTimer);
      if (!opened) {
        wsFailures += 1;
        startHttpPolling();
        return;
      }
      el.wsLinkText.textContent = 'Reconnecting...';
      el.wsLinkText.className = 'text-err';
      setTimeout(connectWebSocket, 2000);
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'init') {
        applySnapshot(msg, false);
        loadChartHistory(state.settings.chartWindowMinutes || 15);
        refreshAlertsTable();
        refreshSerialPorts();
      } else if (msg.type === 'telemetry') {
        state.actuator = msg.actuator;
        state.hardwareStatus = msg.hardwareStatus;
        state.simulatorStatus = msg.simulatorStatus;
        state.activeAlert = msg.activeAlert;

        renderTelemetry(msg.sample, msg.packetCount);
        renderActuator();
        renderHardwareStatus();
        renderSimulatorStatus();
        renderAlertState(msg.sample);
        chart.addSample(msg.sample);
      } else if (msg.type === 'actuator_updated') {
        state.actuator = msg.actuator;
        renderActuator();
      } else if (msg.type === 'settings_updated') {
        state.settings = msg.settings;
        state.activeAlert = msg.activeAlert;
        renderSettings();
        renderAlertState(null);
      } else if (msg.type === 'simulator_updated') {
        state.simulatorStatus = msg.simulatorStatus;
        state.hardwareStatus = msg.hardwareStatus;
        renderSimulatorStatus();
        renderHardwareStatus();
      } else if (msg.type === 'status_updated' || msg.type === 'serial_updated') {
        if (msg.hardwareStatus) state.hardwareStatus = msg.hardwareStatus;
        if (msg.serialStatus) state.serialStatus = msg.serialStatus;
        if (msg.simulatorStatus) state.simulatorStatus = msg.simulatorStatus;
        renderHardwareStatus();
        renderSimulatorStatus();
        refreshSerialPorts();
      } else if (msg.type === 'alert_triggered') {
        state.activeAlert = msg.alert;
        state.dismissedModalAlertId = null;
        renderAlertState(null);
        refreshAlertsTable();
      } else if (msg.type === 'alert_updated') {
        state.activeAlert = msg.alert;
        renderAlertState(null);
      } else if (msg.type === 'alert_acknowledged' || msg.type === 'alert_resolved') {
        if (msg.type === 'alert_resolved') {
          state.activeAlert = null;
          alarmAudio.stopAlarm();
        } else {
          state.activeAlert = msg.alert;
          alarmAudio.muteAlert(msg.alert.id);
        }
        renderAlertState(null);
        refreshAlertsTable();
      } else if (msg.type === 'notice') {
        showToast(msg.message);
      }
    };
  }

  // --- Event Listeners ---
  function sendControl(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'control', payload }));
    } else {
      api('/api/control', 'POST', payload)
        .then((res) => {
          if (res.actuator) {
            state.actuator = res.actuator;
            renderActuator();
          }
        })
        .catch((err) => showToast(err.message));
    }
  }

  async function acknowledgeActive() {
    if (state.activeAlert) {
      alarmAudio.muteAlert(state.activeAlert.id);
    }
    try {
      await api('/api/alerts/acknowledge-active', 'POST');
      el.alertModal.classList.add('hidden');
      refreshAlertsTable();
    } catch (err) {
      showToast(err.message);
    }
  }

  el.bannerAckBtn.addEventListener('click', acknowledgeActive);
  el.modalAckBtn.addEventListener('click', acknowledgeActive);
  el.ackAllBtn.addEventListener('click', acknowledgeActive);

  el.modalCloseBtn.addEventListener('click', () => {
    if (state.activeAlert) {
      state.dismissedModalAlertId = state.activeAlert.id;
    }
    el.alertModal.classList.add('hidden');
  });

  el.alertTableBody.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ack-row-btn');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    alarmAudio.muteAlert(id);
    await api(`/api/alerts/${id}/acknowledge`, 'POST');
    refreshAlertsTable();
  });

  el.modeAutoBtn.addEventListener('click', () => sendControl({ mode: 'AUTO', estop: false }));
  el.modeManualBtn.addEventListener('click', () => {
    sendControl({ mode: 'MANUAL', pwm: state.manualPwm, direction: state.manualDir, estop: false });
  });

  document.querySelectorAll('.dir-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.dir-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.manualDir = btn.dataset.dir;
      sendControl({ mode: 'MANUAL', pwm: Number(el.pwmSlider.value), direction: state.manualDir });
    });
  });

  el.pwmSlider.addEventListener('input', () => {
    const val = Number(el.pwmSlider.value);
    state.manualPwm = val;
    el.pwmSliderReadout.textContent = `${val}%`;
    sendControl({ mode: 'MANUAL', pwm: val, direction: state.manualDir });
  });

  document.querySelectorAll('.btn-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.pwm);
      state.manualPwm = val;
      el.pwmSlider.value = val;
      el.pwmSliderReadout.textContent = `${val}%`;
      sendControl({ mode: 'MANUAL', pwm: val, direction: val === 0 ? 'IDLE' : state.manualDir });
    });
  });

  el.estopBtn.addEventListener('click', () => {
    sendControl({ estop: true });
    showToast('EMERGENCY STOP engaged — Motor PWM forced to 0%');
  });

  el.estopResetBtn.addEventListener('click', () => {
    sendControl({ estop: false, mode: 'AUTO' });
    showToast('E-Stop cleared — Closed-loop AUTO PID resumed');
  });

  el.saveThresholdsBtn.addEventListener('click', async () => {
    try {
      const payload = {
        lowerThreshold: Number(el.inputLower.value),
        targetTemp: Number(el.inputTarget.value),
        upperThreshold: Number(el.inputUpper.value)
      };
      await api('/api/thresholds', 'POST', payload);
      el.thresholdMsg.textContent = 'Thresholds updated & saved to SQLite.';
      setTimeout(() => { el.thresholdMsg.textContent = ''; }, 3000);
    } catch (err) {
      el.thresholdMsg.textContent = err.message;
    }
  });

  el.resetThresholdsBtn.addEventListener('click', async () => {
    try {
      await api('/api/thresholds', 'POST', { lowerThreshold: 36.5, targetTemp: 37.0, upperThreshold: 37.5 });
      el.thresholdMsg.textContent = 'Defaults restored (36.5 / 37.0 / 37.5 °C).';
      setTimeout(() => { el.thresholdMsg.textContent = ''; }, 3000);
    } catch (err) {
      el.thresholdMsg.textContent = err.message;
    }
  });

  document.querySelectorAll('#chart-window-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#chart-window-group .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const minutes = Number(btn.dataset.minutes);
      loadChartHistory(minutes);
    });
  });

  el.simToggle.addEventListener('change', async () => {
    await api('/api/simulator', 'POST', { enabled: el.simToggle.checked });
  });

  document.querySelectorAll('.scenario-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/api/simulator', 'POST', { enabled: true, scenario: btn.dataset.scenario });
      showToast(`Simulator scenario: ${btn.textContent.trim()}`);
    });
  });

  el.refreshPortsBtn.addEventListener('click', refreshSerialPorts);

  el.serialConnectBtn.addEventListener('click', async () => {
    try {
      if (state.serialStatus.connected) {
        await api('/api/serial/disconnect', 'POST');
        showToast('STM32 Serial port disconnected');
      } else {
        const portPath = el.serialPortSelect.value;
        if (!portPath) {
          showToast('Select a valid COM/Serial port first');
          return;
        }
        await api('/api/serial/connect', 'POST', { portPath, baudRate: 115200 });
        showToast(`Connected to STM32 Blue Pill on ${portPath}`);
      }
      refreshSerialPorts();
    } catch (err) {
      showToast(`Serial Error: ${err.message}`);
    }
  });

  el.audioToggleBtn.addEventListener('click', () => {
    const enabled = alarmAudio.toggleGlobal();
    el.audioIcon.innerHTML = enabled ? '&#128266;' : '&#128263;';
    el.audioLabel.textContent = enabled ? 'Audio Armed' : 'Audio Muted';
  });

  el.themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('thermocare_theme', next);
    el.themeIcon.innerHTML = next === 'dark' ? '&#9788;' : '&#9790;';
    el.themeLabel.textContent = next === 'dark' ? 'Light Theme' : 'Dark Theme';
    chart.draw();
  });

  // Restore saved theme preference
  const savedTheme = localStorage.getItem('thermocare_theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
    el.themeIcon.innerHTML = savedTheme === 'dark' ? '&#9788;' : '&#9790;';
    el.themeLabel.textContent = savedTheme === 'dark' ? 'Light Theme' : 'Dark Theme';
  }

  // Update "X seconds ago" ticker smoothly
  setInterval(renderHardwareStatus, 1000);

  connectWebSocket();
})();
