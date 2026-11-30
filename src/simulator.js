const EventEmitter = require('events');

/**
 * Built-in hardware thermal chamber simulator.
 * Models chamber temperature drift, actuator cooling/heating response,
 * and selectable clinical test scenarios (Normal, Hypothermia Drift, Hyperthermia Spike).
 */
class ThermalSimulator extends EventEmitter {
  constructor() {
    super();
    this.enabled = true;
    this.scenario = 'NORMAL'; // 'NORMAL' | 'HYPOTHERMIA_DRIFT' | 'HYPERTHERMIA_SPIKE'
    this.scenarioTicks = 0;

    this.temp = 37.02;
    this.bodyTemp = 37.0;
    this.humidity = 48.2;

    this.actuatorPwm = 0;
    this.actuatorDir = 'IDLE';
    this.actuatorMode = 'AUTO';

    this.timer = null;
    this.lastTickMs = 0;
  }

  start({ backgroundTimer = true } = {}) {
    this.enabled = true;
    if (backgroundTimer && !this.timer) {
      this.timer = setInterval(() => this.tick(), 1000);
    }
    // Emit an immediate sample on start so UI populates without delay
    this.lastTickMs = Date.now();
    this.emitSample();
  }

  tickIfDue(minIntervalMs = 900) {
    if (!this.enabled) return false;
    const now = Date.now();
    if (now - this.lastTickMs >= minIntervalMs) {
      this.tick();
      return true;
    }
    return false;
  }

  stop() {
    this.enabled = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setScenario(scenario) {
    const valid = ['NORMAL', 'HYPOTHERMIA_DRIFT', 'HYPERTHERMIA_SPIKE'];
    if (!valid.includes(scenario)) return false;
    this.scenario = scenario;
    this.scenarioTicks = 0;
    return true;
  }

  setActuatorState({ pwm, direction, mode }) {
    if (typeof pwm === 'number') this.actuatorPwm = pwm;
    if (direction) this.actuatorDir = direction;
    if (mode) this.actuatorMode = mode;
  }

  tick() {
    if (!this.enabled) return;

    this.lastTickMs = Date.now();
    this.scenarioTicks += 1;

    // External environmental thermal disturbance (°C/sec)
    let disturbance = 0;
    if (this.scenario === 'NORMAL') {
      // Gentle natural oscillation around 37.0°C with mild ambient cooling loss
      const wave = Math.sin(this.scenarioTicks * 0.08) * 0.025;
      disturbance = wave - 0.008;
    } else if (this.scenario === 'HYPOTHERMIA_DRIFT') {
      // Initial 18s acute cold exposure so chamber crosses < 36.5°C, then sustained cold draft
      disturbance = this.scenarioTicks <= 18 ? -0.145 : -0.052;
    } else if (this.scenario === 'HYPERTHERMIA_SPIKE') {
      // Initial 18s thermal spike so chamber crosses > 37.5°C, then sustained fever load
      disturbance = this.scenarioTicks <= 18 ? 0.145 : 0.052;
    }

    // Actuator thermal effect (°C/sec at 100% PWM = 0.095°C/s)
    const maxActuatorPower = 0.095;
    let actuatorDelta = 0;
    if (this.actuatorDir === 'COOLING') {
      actuatorDelta = -(this.actuatorPwm / 100) * maxActuatorPower;
    } else if (this.actuatorDir === 'HEATING') {
      actuatorDelta = (this.actuatorPwm / 100) * maxActuatorPower;
    }

    // Sensor micro-noise (±0.015°C)
    const noise = (Math.random() - 0.5) * 0.03;

    this.temp = Math.max(30.0, Math.min(43.0, this.temp + disturbance + actuatorDelta + noise));

    // Core body temp tracks chamber temperature with slower thermal inertia
    this.bodyTemp = this.bodyTemp + (this.temp - this.bodyTemp) * 0.06 + (Math.random() - 0.5) * 0.01;

    // Relative humidity inversely shifts slightly with temperature
    this.humidity = Math.max(
      25,
      Math.min(80, 48.0 - (this.temp - 37.0) * 1.4 + (Math.random() - 0.5) * 0.3)
    );

    this.emitSample();
  }

  emitSample() {
    this.emit('telemetry', {
      temp: Number(this.temp.toFixed(2)),
      bodyTemp: Number(this.bodyTemp.toFixed(2)),
      humidity: Number(this.humidity.toFixed(1)),
      pwm: this.actuatorPwm,
      mode: this.actuatorMode,
      direction: this.actuatorDir,
      board: 'SIMULATOR',
      ipOrPort: `localhost (sim:${this.scenario})`
    });
  }

  getStatus() {
    return {
      enabled: this.enabled,
      scenario: this.scenario,
      scenarioTicks: this.scenarioTicks
    };
  }
}

module.exports = ThermalSimulator;
