const fs = require('fs');
const os = require('os');
const path = require('path');
const initSqlJs = require('sql.js');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_DIR = IS_SERVERLESS ? path.join(os.tmpdir(), 'thermocare-data') : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'telemetry.db');
let canPersistToDisk = true;

let db = null;
let initPromise = null;
let persistTimer = null;
let dirty = false;

const DEFAULT_SETTINGS = {
  targetTemp: 37.0,
  lowerThreshold: 36.5,
  upperThreshold: 37.5,
  pidKp: 45.0,
  pidKi: 2.5,
  pidKd: 12.0,
  chartWindowMinutes: 15
};

/**
 * Initialize SQLite database via sql.js (pure WASM, zero native build tools required)
 * and ensure schema + default settings exist.
 */
async function initDb() {
  if (db) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
    } catch {
      canPersistToDisk = false;
    }

    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    const wasmBinary = fs.readFileSync(wasmPath);
    const SQL = await initSqlJs({ wasmBinary });

    if (canPersistToDisk && fs.existsSync(DB_PATH)) {
      const fileBuffer = fs.readFileSync(DB_PATH);
      db = new SQL.Database(fileBuffer);
    } else {
      db = new SQL.Database();
    }

  db.run(`
    CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      epoch_ms INTEGER NOT NULL,
      temp REAL NOT NULL,
      body_temp REAL,
      humidity REAL,
      pwm INTEGER NOT NULL,
      mode TEXT NOT NULL,
      direction TEXT NOT NULL,
      source TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_epoch ON telemetry(epoch_ms);

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      start_time TEXT NOT NULL,
      start_epoch INTEGER NOT NULL,
      end_time TEXT,
      end_epoch INTEGER,
      peak_temp REAL NOT NULL,
      min_temp REAL NOT NULL,
      threshold REAL NOT NULL,
      status TEXT NOT NULL,
      acknowledged_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_start ON alerts(start_epoch);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Seed missing default settings
  const existing = getSettingsRaw();
  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[key] === undefined) {
      db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(val)]);
    }
  }

  persistImmediate();

  // Periodic background flush every 5 seconds when dirty (skip long-lived timer on serverless)
  if (!IS_SERVERLESS && !persistTimer) {
    persistTimer = setInterval(() => {
      if (dirty) {
        persistImmediate();
      }
    }, 5000);
  }
  })();

  return initPromise;
}

function persistImmediate() {
  if (!db || !canPersistToDisk) return;
  try {
    const data = db.export();
    const buffer = Buffer.from(data);
    const tmpPath = `${DB_PATH}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, DB_PATH);
    dirty = false;
  } catch (err) {
    console.error('[DB] Failed to persist SQLite file:', err.message);
  }
}

function markDirty() {
  dirty = true;
}

function getSettingsRaw() {
  const res = db.exec('SELECT key, value FROM settings');
  const out = {};
  if (res.length > 0) {
    for (const [key, value] of res[0].values) {
      try {
        out[key] = JSON.parse(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

function getSettings() {
  return { ...DEFAULT_SETTINGS, ...getSettingsRaw() };
}

function saveSettings(partial) {
  const current = getSettings();
  const next = { ...current, ...partial };
  for (const [key, val] of Object.entries(next)) {
    db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(val)]);
  }
  persistImmediate();
  return next;
}

function insertTelemetry(sample) {
  if (!db) return;
  db.run(
    `INSERT INTO telemetry (timestamp, epoch_ms, temp, body_temp, humidity, pwm, mode, direction, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sample.timestamp,
      sample.epochMs,
      sample.temp,
      sample.bodyTemp ?? null,
      sample.humidity ?? null,
      sample.pwm,
      sample.mode,
      sample.direction,
      sample.source
    ]
  );

  // Prune records older than 24 hours occasionally (~1 in 60 inserts)
  if (Math.random() < 0.02) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    db.run('DELETE FROM telemetry WHERE epoch_ms < ?', [cutoff]);
  }
  markDirty();
}

function queryRows(sql, params = []) {
  if (!db) return [];
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function getTelemetrySince(sinceEpochMs, limit = 3600) {
  const rows = queryRows(
    `SELECT timestamp, epoch_ms AS epochMs, temp, body_temp AS bodyTemp, humidity, pwm, mode, direction, source
     FROM telemetry
     WHERE epoch_ms >= ?
     ORDER BY epoch_ms DESC
     LIMIT ?`,
    [sinceEpochMs, limit]
  );
  return rows.reverse();
}

function createAlert({ type, temp, threshold, timestamp, epochMs }) {
  db.run(
    `INSERT INTO alerts (type, start_time, start_epoch, peak_temp, min_temp, threshold, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [type, timestamp, epochMs, temp, temp, threshold, 'ACTIVE']
  );
  const res = db.exec('SELECT last_insert_rowid() AS id');
  const id = res[0].values[0][0];
  persistImmediate();
  return getAlertById(id);
}

function getAlertById(id) {
  const rows = queryRows('SELECT * FROM alerts WHERE id = ?', [id]);
  return rows[0] || null;
}

function getActiveAlert() {
  const rows = queryRows(
    `SELECT * FROM alerts WHERE status IN ('ACTIVE', 'ACKNOWLEDGED') AND end_epoch IS NULL ORDER BY id DESC LIMIT 1`
  );
  return rows[0] || null;
}

function updateAlertExtrema(id, temp) {
  const existing = getAlertById(id);
  if (!existing) return null;
  const peak = Math.max(existing.peak_temp, temp);
  const min = Math.min(existing.min_temp, temp);
  if (peak !== existing.peak_temp || min !== existing.min_temp) {
    db.run('UPDATE alerts SET peak_temp = ?, min_temp = ? WHERE id = ?', [peak, min, id]);
    markDirty();
  }
  return { ...existing, peak_temp: peak, min_temp: min };
}

function acknowledgeAlert(id, timestamp) {
  const existing = getAlertById(id);
  if (!existing) return null;
  const nextStatus = existing.end_epoch ? 'RESOLVED' : 'ACKNOWLEDGED';
  db.run('UPDATE alerts SET status = ?, acknowledged_at = ? WHERE id = ?', [
    nextStatus,
    existing.acknowledged_at || timestamp,
    id
  ]);
  persistImmediate();
  return getAlertById(id);
}

function resolveAlert(id, temp, timestamp, epochMs) {
  const existing = getAlertById(id);
  if (!existing) return null;
  const peak = Math.max(existing.peak_temp, temp);
  const min = Math.min(existing.min_temp, temp);
  db.run(
    'UPDATE alerts SET end_time = ?, end_epoch = ?, peak_temp = ?, min_temp = ?, status = ? WHERE id = ?',
    [timestamp, epochMs, peak, min, 'RESOLVED', id]
  );
  persistImmediate();
  return getAlertById(id);
}

function getAlerts(limit = 100) {
  return queryRows('SELECT * FROM alerts ORDER BY id DESC LIMIT ?', [limit]);
}

function toCsv(rows, headers) {
  const escape = (v) => {
    if (v === null || v === undefined) return '';
    const str = String(v);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escape(row[h])).join(','));
  }
  return lines.join('\n');
}

function exportTelemetryCsv(sinceEpochMs) {
  const rows = getTelemetrySince(sinceEpochMs, 10000);
  return toCsv(rows, ['timestamp', 'temp', 'bodyTemp', 'humidity', 'pwm', 'mode', 'direction', 'source']);
}

function exportAlertsCsv() {
  const rows = getAlerts(500);
  return toCsv(rows, [
    'id',
    'type',
    'start_time',
    'end_time',
    'min_temp',
    'peak_temp',
    'threshold',
    'status',
    'acknowledged_at'
  ]);
}

function closeDb() {
  if (persistTimer) {
    clearInterval(persistTimer);
    persistTimer = null;
  }
  persistImmediate();
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = {
  initDb,
  getSettings,
  saveSettings,
  insertTelemetry,
  getTelemetrySince,
  createAlert,
  getAlertById,
  getActiveAlert,
  updateAlertExtrema,
  acknowledgeAlert,
  resolveAlert,
  getAlerts,
  exportTelemetryCsv,
  exportAlertsCsv,
  closeDb
};
