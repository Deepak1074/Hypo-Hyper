const EventEmitter = require('events');

let SerialPort = null;
let ReadlineParser = null;
let serialLoadError = null;

try {
  ({ SerialPort } = require('serialport'));
  ({ ReadlineParser } = require('@serialport/parser-readline'));
} catch (err) {
  serialLoadError = err.message;
}

/**
 * Optional USB Serial UART bridge for STM32 Blue Pill (STM32F103C8T6)
 * communicating at 115200 baud with newline-delimited JSON packets.
 */
class SerialBridge extends EventEmitter {
  constructor() {
    super();
    this.port = null;
    this.parser = null;
    this.portPath = null;
    this.baudRate = 115200;
    this.connected = false;
    this.lastError = serialLoadError;
  }

  isAvailable() {
    return Boolean(SerialPort && ReadlineParser);
  }

  async listPorts() {
    if (!this.isAvailable()) {
      return [];
    }
    try {
      const ports = await SerialPort.list();
      return ports.map((p) => ({
        path: p.path,
        manufacturer: p.manufacturer || 'Unknown',
        serialNumber: p.serialNumber || '',
        vendorId: p.vendorId || '',
        productId: p.productId || ''
      }));
    } catch (err) {
      this.lastError = err.message;
      return [];
    }
  }

  async connect(portPath, baudRate = 115200) {
    if (!this.isAvailable()) {
      throw new Error(`SerialPort module unavailable: ${serialLoadError || 'not installed'}`);
    }
    if (!portPath) {
      throw new Error('COM/Serial port path is required');
    }

    if (this.port && this.port.isOpen) {
      await this.disconnect();
    }

    this.portPath = portPath;
    this.baudRate = Number(baudRate) || 115200;
    this.lastError = null;

    return new Promise((resolve, reject) => {
      const port = new SerialPort({
        path: this.portPath,
        baudRate: this.baudRate,
        autoOpen: false
      });

      const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

      port.open((err) => {
        if (err) {
          this.lastError = err.message;
          this.connected = false;
          reject(err);
          return;
        }

        this.port = port;
        this.parser = parser;
        this.connected = true;
        this.emit('connected', { portPath: this.portPath, baudRate: this.baudRate });
        resolve(this.getStatus());
      });

      parser.on('data', (rawLine) => {
        const line = String(rawLine).trim();
        if (!line || !line.startsWith('{')) return;
        try {
          const payload = JSON.parse(line);
          if (typeof payload.temp === 'number' && Number.isFinite(payload.temp)) {
            this.emit('telemetry', {
              ...payload,
              board: payload.board || 'STM32 Blue Pill',
              ipOrPort: `${this.portPath} @ ${this.baudRate}`
            });
          }
        } catch {
          // Ignore partial/boot serial lines
        }
      });

      port.on('error', (err) => {
        this.lastError = err.message;
        this.emit('error', err);
      });

      port.on('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.port = null;
        this.parser = null;
        if (wasConnected) {
          this.emit('disconnected', { portPath: this.portPath });
        }
      });
    });
  }

  async disconnect() {
    if (!this.port) {
      this.connected = false;
      return this.getStatus();
    }
    const currentPort = this.port;
    return new Promise((resolve) => {
      if (!currentPort.isOpen) {
        this.connected = false;
        this.port = null;
        this.parser = null;
        resolve(this.getStatus());
        return;
      }
      currentPort.close(() => {
        this.connected = false;
        this.port = null;
        this.parser = null;
        resolve(this.getStatus());
      });
    });
  }

  sendCommand(cmdObj) {
    if (!this.port || !this.connected || !this.port.isOpen) {
      return false;
    }
    try {
      const line = `${JSON.stringify(cmdObj)}\n`;
      this.port.write(line);
      return true;
    } catch (err) {
      this.lastError = err.message;
      return false;
    }
  }

  getStatus() {
    return {
      available: this.isAvailable(),
      connected: this.connected,
      portPath: this.portPath,
      baudRate: this.baudRate,
      lastError: this.lastError
    };
  }
}

module.exports = SerialBridge;
