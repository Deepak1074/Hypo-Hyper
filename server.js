const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const db = require('./src/db');
const ThermalPidController = require('./src/pidController');
const ThermalSimulator = require('./src/simulator');
const SerialBridge = require('./src/serialBridge');

const PORT = Number(process.env.PORT) || 3000;
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let initReadyPromise = null;
async function ensureInitialized() {
  if (settings) return;
  if (!initReadyPromise) {
    initReadyPromise = (async () => {
      await db.initDb();
      settings = db.getSettings();
      pid.updateGains({ kp: settings.pidKp, ki: settings.pidKi, kd: settings.pidKd });
      activeAlert = db.getActiveAlert();
      simulator.start({ backgroundTimer: !IS_SERVERLESS });
    })();
  }
  return initReadyPromise;
}

app.use(async (req, res, next) => {
  try {
    await ensureInitialized();
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const pid = new ThermalPidController();
const simulator = new ThermalSimulator();
const serialBridge = new SerialBridge();

const uiClients = new Set();
const hardwareClients = new Map(); // ws -> { board, ip, connectedAt, lastSeen }

let settings = null;
let activeAlert = null;
let latestTelemetry = null;
let packetCount = 0;

const actuator = {
  mode: 'AUTO',       // 'AUTO' | 'MANUAL'
  pwm: 0,             // 0..100
  direction: 'IDLE',  // 'COOLING' | 'HEATING' | 'IDLE'
  estop: false,
  pidDebug: { error: 0, pTerm: 0, iTerm: 0, dTerm: 0 }
};

const hardwareStatus = {
  connected: false,
  boardType: 'NONE',
  endpoint: 'Not connected',
  lastPacketAt: null,
  lastPacketEpochMs: null
};

function broadcastToUi(payload) {
  const msg = JSON.stringify(payload);
  for (const client of uiClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

function buildActuatorCommand() {
  return {
    cmd: actuator.estop ? 'ESTOP' : 'ACTUATE',
    mode: actuator.mode,
    pwm: actuator.pwm,
    dir: actuator.direction,
    target: settings.targetTemp,
    estop: actuator.estop
  };
}

function dispatchActuatorCommand() {
  const cmd = buildActuatorCommand();
  simulator.setActuatorState({
    pwm: actuator.pwm,
    direction: actuator.direction,
    mode: actuator.mode
  });

  // Push to all ESP32/ESP8266 WebSocket boards
  const cmdStr = JSON.stringify(cmd);
  for (const [hwWs] of hardwareClients.entries()) {
    if (hwWs.readyState === WebSocket.OPEN) {
      hwWs.send(cmdStr);
    }
  }

  // Push to STM32 Blue Pill over USB Serial UART
  if (serialBridge.connected) {
    serialBridge.sendCommand(cmd);
  }
}

function getFullState() {
  return {
    settings,
    actuator,
    hardwareStatus,
    serialStatus: serialBridge.getStatus(),
    simulatorStatus: simulator.getStatus(),
    activeAlert,
    latestTelemetry,
    packetCount
  };
}

function evaluateAlerts(temp, timestamp, epochMs) {
  const lower = settings.lowerThreshold;
  const upper = settings.upperThreshold;
  const hysteresis = 0.03;

  let condition = null;
  let breachedThreshold = null;

  if (temp < lower) {
    condition = 'HYPOTHERMIA';
    breachedThreshold = lower;
  } else if (temp > upper) {
    condition = 'HYPERTHERMIA';
    breachedThreshold = upper;
  }

  // If an alert is currently open
  if (activeAlert) {
    // Same excursion type continues
    if (condition === activeAlert.type) {
      activeAlert = db.updateAlertExtrema(activeAlert.id, temp);
      broadcastToUi({ type: 'alert_updated', alert: activeAlert });
      return;
    }

    // Condition flipped directly or returned safely inside hysteresis band
    const safeFromHypo = activeAlert.type === 'HYPOTHERMIA' && temp >= lower + hysteresis && (!condition);
    const safeFromHyper = activeAlert.type === 'HYPERTHERMIA' && temp <= upper - hysteresis && (!condition);

    if (condition && condition !== activeAlert.type) {
      const resolved = db.resolveAlert(activeAlert.id, temp, timestamp, epochMs);
      activeAlert = null;
      broadcastToUi({ type: 'alert_resolved', alert: resolved });
    } else if (safeFromHypo || safeFromHyper) {
      const resolved = db.resolveAlert(activeAlert.id, temp, timestamp, epochMs);
      activeAlert = null;
      broadcastToUi({ type: 'alert_resolved', alert: resolved });
      return;
    } else {
      // Still within hysteresis zone of the previous alert
      activeAlert = db.updateAlertExtrema(activeAlert.id, temp);
      return;
    }
  }

  // Trigger a new alert if threshold breached
  if (condition) {
    activeAlert = db.createAlert({
      type: condition,
      temp,
      threshold: breachedThreshold,
      timestamp,
      epochMs
    });
    broadcastToUi({ type: 'alert_triggered', alert: activeAlert });
  }
}

function handleIncomingTelemetry(raw, sourceMeta = {}) {
  const temp = Number(raw.temp);
  if (!Number.isFinite(temp)) return;

  const bodyTemp = raw.bodyTemp !== undefined && raw.bodyTemp !== null ? Number(raw.bodyTemp) : null;
  const humidity = raw.humidity !== undefined && raw.humidity !== null ? Number(raw.humidity) : null;

  const epochMs = Date.now();
  const timestamp = new Date(epochMs).toISOString();
  const boardType = sourceMeta.board || raw.board || 'UNKNOWN';
  const endpoint = sourceMeta.endpoint || raw.ipOrPort || 'Unknown';

  // If real hardware sends telemetry while simulator is running, auto-pause simulator
  if (boardType !== 'SIMULATOR' && simulator.enabled) {
    simulator.stop();
    broadcastToUi({
      type: 'notice',
      level: 'info',
      message: `Physical hardware (${boardType}) detected — Hardware Simulator paused automatically.`
    });
  }

  packetCount += 1;
  hardwareStatus.connected = true;
  hardwareStatus.boardType = boardType;
  hardwareStatus.endpoint = endpoint;
  hardwareStatus.lastPacketAt = timestamp;
  hardwareStatus.lastPacketEpochMs = epochMs;

  // Closed-loop PID computation in AUTO mode
  if (actuator.mode === 'AUTO' && !actuator.estop) {
    const pidOut = pid.compute(temp, settings.targetTemp, epochMs);
    actuator.pwm = pidOut.pwm;
    actuator.direction = pidOut.direction;
    actuator.pidDebug = {
      error: pidOut.error,
      pTerm: pidOut.pTerm,
      iTerm: pidOut.iTerm,
      dTerm: pidOut.dTerm
    };
  } else if (actuator.estop) {
    actuator.pwm = 0;
    actuator.direction = 'IDLE';
  }

  const sample = {
    timestamp,
    epochMs,
    temp: Number(temp.toFixed(2)),
    bodyTemp: bodyTemp !== null && Number.isFinite(bodyTemp) ? Number(bodyTemp.toFixed(2)) : null,
    humidity: humidity !== null && Number.isFinite(humidity) ? Number(humidity.toFixed(1)) : null,
    pwm: actuator.pwm,
    mode: actuator.mode,
    direction: actuator.direction,
    source: boardType
  };

  latestTelemetry = sample;
  db.insertTelemetry(sample);
  evaluateAlerts(sample.temp, timestamp, epochMs);
  dispatchActuatorCommand();

  broadcastToUi({
    type: 'telemetry',
    sample,
    actuator,
    hardwareStatus,
    simulatorStatus: simulator.getStatus(),
    activeAlert,
    packetCount
  });
}

function applyControlUpdate(body = {}) {
  if (body.estop === true) {
    actuator.estop = true;
    actuator.mode = 'MANUAL';
    actuator.pwm = 0;
    actuator.direction = 'IDLE';
    pid.reset();
  } else {
    if (body.estop === false) {
      actuator.estop = false;
    }
    if (body.mode === 'AUTO' || body.mode === 'MANUAL') {
      if (actuator.mode !== body.mode) {
        pid.reset();
      }
      actuator.mode = body.mode;
      if (body.mode === 'AUTO') {
        actuator.estop = false;
      }
    }
    if (actuator.mode === 'MANUAL' && !actuator.estop) {
      if (body.pwm !== undefined) {
        const parsedPwm = Math.max(0, Math.min(100, Math.round(Number(body.pwm))));
        if (Number.isFinite(parsedPwm)) {
          actuator.pwm = parsedPwm;
        }
      }
      if (['COOLING', 'HEATING', 'IDLE'].includes(body.direction)) {
        actuator.direction = body.direction;
      } else if (actuator.pwm > 0 && actuator.direction === 'IDLE') {
        actuator.direction = 'COOLING';
      }
      if (actuator.pwm === 0) {
        actuator.direction = 'IDLE';
      }
    }
  }

  dispatchActuatorCommand();
  broadcastToUi({
    type: 'actuator_updated',
    actuator
  });
  return actuator;
}

function applyThresholdsUpdate(body = {}) {
  const lower = Number(body.lowerThreshold ?? settings.lowerThreshold);
  const upper = Number(body.upperThreshold ?? settings.upperThreshold);
  const target = Number(body.targetTemp ?? settings.targetTemp);

  if (!Number.isFinite(lower) || !Number.isFinite(upper) || !Number.isFinite(target)) {
    throw new Error('Thresholds must be valid numbers.');
  }
  if (lower < 25 || upper > 45 || lower >= target || target >= upper) {
    throw new Error('Require 25.0 <= lower < target < upper <= 45.0 °C.');
  }

  const next = {
    lowerThreshold: Number(lower.toFixed(2)),
    upperThreshold: Number(upper.toFixed(2)),
    targetTemp: Number(target.toFixed(2))
  };

  if (body.chartWindowMinutes !== undefined) {
    const win = Number(body.chartWindowMinutes);
    if ([10, 15, 20, 30].includes(win)) {
      next.chartWindowMinutes = win;
    }
  }

  settings = db.saveSettings(next);
  pid.updateGains({ kp: settings.pidKp, ki: settings.pidKi, kd: settings.pidKd });

  if (latestTelemetry) {
    evaluateAlerts(latestTelemetry.temp, new Date().toISOString(), Date.now());
  }
  dispatchActuatorCommand();
  broadcastToUi({ type: 'settings_updated', settings, activeAlert });
  return settings;
}

function applyAcknowledgeAlert(alertId) {
  const nowIso = new Date().toISOString();
  const targetId = alertId || (activeAlert ? activeAlert.id : null);
  if (!targetId) return null;

  const updated = db.acknowledgeAlert(targetId, nowIso);
  if (activeAlert && activeAlert.id === targetId) {
    activeAlert = updated;
  }
  broadcastToUi({ type: 'alert_acknowledged', alert: updated });
  return updated;
}

// --- REST API Routes ---

app.get('/api/status', (req, res) => {
  if (IS_SERVERLESS && simulator.enabled) {
    simulator.tickIfDue(850);
  }
  res.json(getFullState());
});

app.get('/api/poll', (req, res) => {
  if (IS_SERVERLESS && simulator.enabled) {
    simulator.tickIfDue(850);
  }
  const minutes = Math.max(1, Math.min(1440, Number(req.query.minutes) || settings.chartWindowMinutes || 15));
  const sinceEpochMs = Date.now() - minutes * 60 * 1000;
  const samples = db.getTelemetrySince(sinceEpochMs, 3600);
  res.json({
    ...getFullState(),
    minutes,
    samples
  });
});

app.get('/api/telemetry', (req, res) => {
  const minutes = Math.max(1, Math.min(1440, Number(req.query.minutes) || settings.chartWindowMinutes || 15));
  const sinceEpochMs = Date.now() - minutes * 60 * 1000;
  const rows = db.getTelemetrySince(sinceEpochMs, 3600);
  res.json({ minutes, samples: rows });
});

app.get('/api/alerts', (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
  res.json({ alerts: db.getAlerts(limit), activeAlert });
});

app.post('/api/alerts/:id/acknowledge', (req, res) => {
  const id = Number(req.params.id);
  const updated = applyAcknowledgeAlert(id);
  if (!updated) {
    return res.status(404).json({ error: 'Alert not found' });
  }
  res.json({ alert: updated });
});

app.post('/api/alerts/acknowledge-active', (req, res) => {
  const updated = applyAcknowledgeAlert();
  res.json({ alert: updated });
});

app.post('/api/thresholds', (req, res) => {
  try {
    const updated = applyThresholdsUpdate(req.body);
    res.json({ settings: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/control', (req, res) => {
  const updated = applyControlUpdate(req.body);
  res.json({ actuator: updated, command: buildActuatorCommand() });
});

app.post('/api/simulator', (req, res) => {
  const { enabled, scenario } = req.body || {};
  if (scenario) {
    simulator.setScenario(scenario);
  }
  if (typeof enabled === 'boolean') {
    if (enabled) {
      simulator.start({ backgroundTimer: !IS_SERVERLESS });
    } else {
      simulator.stop();
      if (hardwareStatus.boardType === 'SIMULATOR') {
        hardwareStatus.connected = false;
        hardwareStatus.boardType = 'NONE';
        hardwareStatus.endpoint = 'Waiting for hardware';
      }
    }
  }
  broadcastToUi({
    type: 'simulator_updated',
    simulatorStatus: simulator.getStatus(),
    hardwareStatus
  });
  res.json({ simulatorStatus: simulator.getStatus(), hardwareStatus });
});

app.get('/api/serial/ports', async (req, res) => {
  const ports = await serialBridge.listPorts();
  res.json({ available: serialBridge.isAvailable(), ports, status: serialBridge.getStatus() });
});

app.post('/api/serial/connect', async (req, res) => {
  try {
    const { portPath, baudRate } = req.body || {};
    const status = await serialBridge.connect(portPath, baudRate || 115200);
    if (simulator.enabled) {
      simulator.stop();
    }
    hardwareStatus.connected = true;
    hardwareStatus.boardType = 'STM32 Blue Pill (Serial)';
    hardwareStatus.endpoint = `${status.portPath} @ ${status.baudRate}`;
    broadcastToUi({
      type: 'serial_updated',
      serialStatus: status,
      simulatorStatus: simulator.getStatus(),
      hardwareStatus
    });
    res.json({ status });
  } catch (err) {
    res.status(400).json({ error: err.message, status: serialBridge.getStatus() });
  }
});

app.post('/api/serial/disconnect', async (req, res) => {
  const status = await serialBridge.disconnect();
  if (hardwareStatus.boardType.startsWith('STM32')) {
    hardwareStatus.connected = false;
    hardwareStatus.boardType = 'NONE';
    hardwareStatus.endpoint = 'Disconnected';
  }
  broadcastToUi({ type: 'serial_updated', serialStatus: status, hardwareStatus });
  res.json({ status });
});

// HTTP Ingestion fallback for ESP8266 / ESP32 REST polling
app.post('/api/telemetry/ingest', (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const board = req.body.board || 'ESP32/ESP8266 (HTTP)';
  handleIncomingTelemetry(req.body, { board, endpoint: `${ip} (HTTP)` });
  res.json(buildActuatorCommand());
});

app.get('/api/export/telemetry.csv', (req, res) => {
  const minutes = Math.max(1, Math.min(1440, Number(req.query.minutes) || 60));
  const csv = db.exportTelemetryCsv(Date.now() - minutes * 60 * 1000);
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="patient_thermal_telemetry.csv"');
  res.send(csv);
});

app.get('/api/export/alerts.csv', (req, res) => {
  const csv = db.exportAlertsCsv();
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="patient_thermal_alerts.csv"');
  res.send(csv);
});

// --- WebSocket Handling (UI Dashboard + ESP32/ESP8266 Hardware) ---

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const role = url.searchParams.get('role');
  const boardParam = url.searchParams.get('board');
  const remoteIp = (req.socket.remoteAddress || '').replace('::ffff:', '') || 'localhost';

  if (role === 'hardware') {
    const board = boardParam || 'ESP32 (Wi-Fi WS)';
    hardwareClients.set(ws, {
      board,
      ip: remoteIp,
      connectedAt: Date.now(),
      lastSeen: Date.now()
    });
    hardwareStatus.connected = true;
    hardwareStatus.boardType = board;
    hardwareStatus.endpoint = `${remoteIp} (WebSocket)`;
    ws.send(JSON.stringify(buildActuatorCommand()));
    broadcastToUi({ type: 'status_updated', hardwareStatus });
  } else {
    uiClients.add(ws);
    ws.send(JSON.stringify({ type: 'init', ...getFullState() }));
  }

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }

    // Allow auto-upgrade to hardware client if a board connects to '/' without ?role=hardware
    if (msg.type === 'hardware_hello' || (typeof msg.temp === 'number' && !uiClients.has(ws))) {
      if (uiClients.has(ws)) uiClients.delete(ws);
      const board = msg.board || boardParam || 'ESP32 (Wi-Fi WS)';
      hardwareClients.set(ws, {
        board,
        ip: remoteIp,
        connectedAt: Date.now(),
        lastSeen: Date.now()
      });
      if (typeof msg.temp === 'number') {
        handleIncomingTelemetry(msg, { board, endpoint: `${remoteIp} (WebSocket)` });
      } else {
        ws.send(JSON.stringify(buildActuatorCommand()));
      }
      return;
    }

    if (hardwareClients.has(ws)) {
      const meta = hardwareClients.get(ws);
      meta.lastSeen = Date.now();
      if (typeof msg.temp === 'number') {
        handleIncomingTelemetry(msg, {
          board: msg.board || meta.board,
          endpoint: `${meta.ip} (WebSocket)`
        });
      }
      return;
    }

    // UI client commands over WebSocket
    if (msg.type === 'control') {
      applyControlUpdate(msg.payload || msg);
    } else if (msg.type === 'acknowledge_alert') {
      applyAcknowledgeAlert(msg.alertId);
    } else if (msg.type === 'thresholds') {
      try {
        applyThresholdsUpdate(msg.payload || msg);
      } catch (err) {
        ws.send(JSON.stringify({ type: 'error', message: err.message }));
      }
    } else if (msg.type === 'simulator') {
      const { enabled, scenario } = msg.payload || msg;
      if (scenario) simulator.setScenario(scenario);
      if (typeof enabled === 'boolean') {
        enabled ? simulator.start() : simulator.stop();
      }
      broadcastToUi({
        type: 'simulator_updated',
        simulatorStatus: simulator.getStatus(),
        hardwareStatus
      });
    }
  });

  ws.on('close', () => {
    uiClients.delete(ws);
    if (hardwareClients.has(ws)) {
      hardwareClients.delete(ws);
      if (hardwareClients.size === 0 && !serialBridge.connected && !simulator.enabled) {
        hardwareStatus.connected = false;
        hardwareStatus.boardType = 'NONE';
        hardwareStatus.endpoint = 'Disconnected';
        broadcastToUi({ type: 'status_updated', hardwareStatus });
      }
    }
  });
});

// Simulator & Serial Bridge event wiring
simulator.on('telemetry', (sample) => {
  handleIncomingTelemetry(sample, {
    board: 'SIMULATOR',
    endpoint: sample.ipOrPort
  });
});

serialBridge.on('telemetry', (sample) => {
  handleIncomingTelemetry(sample, {
    board: sample.board || 'STM32 Blue Pill',
    endpoint: sample.ipOrPort
  });
});

serialBridge.on('disconnected', () => {
  if (hardwareClients.size === 0 && !simulator.enabled) {
    hardwareStatus.connected = false;
    hardwareStatus.boardType = 'NONE';
    hardwareStatus.endpoint = 'Serial disconnected';
  }
  broadcastToUi({
    type: 'serial_updated',
    serialStatus: serialBridge.getStatus(),
    hardwareStatus
  });
});

serialBridge.on('error', (err) => {
  broadcastToUi({
    type: 'notice',
    level: 'error',
    message: `Serial Bridge Error: ${err.message}`
  });
});

// Watchdog for stale hardware packets (> 8 seconds without telemetry)
if (!IS_SERVERLESS) {
  setInterval(() => {
    if (simulator.enabled || !hardwareStatus.connected || !hardwareStatus.lastPacketEpochMs) return;
    const ageMs = Date.now() - hardwareStatus.lastPacketEpochMs;
    if (ageMs > 8000 && hardwareClients.size === 0 && !serialBridge.connected) {
      hardwareStatus.connected = false;
      broadcastToUi({ type: 'status_updated', hardwareStatus });
    }
  }, 2000);
}

async function bootstrap() {
  await ensureInitialized();

  server.listen(PORT, () => {
    console.log(`\n=============================================================`);
    console.log(`  Patient Thermal Monitoring & Actuation Server Running`);
    console.log(`  Dashboard UI : http://localhost:${PORT}`);
    console.log(`  WebSocket    : ws://localhost:${PORT}/ws`);
    console.log(`  Target Temp  : ${settings.targetTemp.toFixed(1)} °C (Safe: ${settings.lowerThreshold.toFixed(1)}–${settings.upperThreshold.toFixed(1)} °C)`);
    console.log(`=============================================================\n`);
  });
}

function shutdown() {
  console.log('\n[Server] Shutting down cleanly...');
  simulator.stop();
  serialBridge.disconnect().catch(() => {});
  db.closeDb();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
}

if (require.main === module) {
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  bootstrap().catch((err) => {
    console.error('[Bootstrap Error]', err);
    process.exit(1);
  });
}

module.exports = app;
