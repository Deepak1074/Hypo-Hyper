/**
 * Closed-loop PID thermal controller for maintaining patient chamber at 37.0°C.
 * Positive error (temp > target) drives COOLING; negative error (temp < target) drives HEATING.
 */
class ThermalPidController {
  constructor(options = {}) {
    this.kp = options.kp ?? 45.0;
    this.ki = options.ki ?? 2.5;
    this.kd = options.kd ?? 12.0;
    this.deadband = options.deadband ?? 0.05;
    this.minActivePwm = options.minActivePwm ?? 15;

    this.integral = 0;
    this.prevError = null;
    this.lastTimestamp = null;
  }

  updateGains({ kp, ki, kd }) {
    if (typeof kp === 'number' && Number.isFinite(kp)) this.kp = kp;
    if (typeof ki === 'number' && Number.isFinite(ki)) this.ki = ki;
    if (typeof kd === 'number' && Number.isFinite(kd)) this.kd = kd;
  }

  reset() {
    this.integral = 0;
    this.prevError = null;
    this.lastTimestamp = null;
  }

  compute(currentTemp, targetTemp = 37.0, nowMs = Date.now()) {
    const error = currentTemp - targetTemp;
    let dt = 1.0;

    if (this.lastTimestamp !== null) {
      dt = Math.min(5.0, Math.max(0.1, (nowMs - this.lastTimestamp) / 1000));
    }
    this.lastTimestamp = nowMs;

    // Damp integral on zero-crossing to avoid overshoot
    if (this.prevError !== null && Math.sign(error) !== Math.sign(this.prevError)) {
      this.integral *= 0.4;
    }

    // Deadband prevents rapid relay/motor hunting around setpoint
    if (Math.abs(error) <= this.deadband) {
      this.integral *= 0.85;
      this.prevError = error;
      return {
        pwm: 0,
        direction: 'IDLE',
        error: Number(error.toFixed(3)),
        pTerm: 0,
        iTerm: Number((this.ki * this.integral).toFixed(2)),
        dTerm: 0
      };
    }

    this.integral = Math.max(-20, Math.min(20, this.integral + error * dt));

    const derivative = this.prevError !== null ? (error - this.prevError) / dt : 0;
    this.prevError = error;

    const pTerm = this.kp * error;
    const iTerm = this.ki * this.integral;
    const dTerm = this.kd * derivative;
    const rawOutput = pTerm + iTerm + dTerm;

    const direction = rawOutput >= 0 ? 'COOLING' : 'HEATING';
    const magnitude = Math.abs(rawOutput);
    const pwm = magnitude < 1
      ? 0
      : Math.min(100, Math.max(this.minActivePwm, Math.round(magnitude)));

    return {
      pwm,
      direction: pwm === 0 ? 'IDLE' : direction,
      error: Number(error.toFixed(3)),
      pTerm: Number(pTerm.toFixed(2)),
      iTerm: Number(iTerm.toFixed(2)),
      dTerm: Number(dTerm.toFixed(2))
    };
  }
}

module.exports = ThermalPidController;
