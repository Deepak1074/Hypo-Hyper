/**
 * High-DPI zero-dependency Canvas time-series chart for clinical temperature telemetry.
 */
class ThermalTelemetryChart {
  constructor(canvas, tooltipEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tooltip = tooltipEl;

    this.samples = [];
    this.windowMinutes = 15;
    this.settings = {
      lowerThreshold: 36.5,
      targetTemp: 37.0,
      upperThreshold: 37.5
    };
    this.hoverIndex = null;

    this.bindEvents();
    this.resize();
  }

  bindEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.handleHover(x, y, rect.width, rect.height);
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.hoverIndex = null;
      this.tooltip.classList.add('hidden');
      this.draw();
    });
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = window.devicePixelRatio || 1;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    this.canvas.width = Math.max(1, Math.floor(w * dpr));
    this.canvas.height = Math.max(1, Math.floor(h * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.draw();
  }

  setSamples(samples) {
    this.samples = samples || [];
    this.pruneOld();
    this.draw();
  }

  addSample(sample) {
    this.samples.push(sample);
    this.pruneOld();
    this.draw();
  }

  setWindowMinutes(minutes) {
    this.windowMinutes = minutes;
    this.pruneOld();
    this.draw();
  }

  setSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    this.draw();
  }

  pruneOld() {
    const cutoff = Date.now() - this.windowMinutes * 60 * 1000;
    while (this.samples.length > 0 && this.samples[0].epochMs < cutoff) {
      this.samples.shift();
    }
  }

  getPalette() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    return {
      grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)',
      axisText: isLight ? '#475569' : '#8ea3bf',
      chamber: isLight ? '#0891b2' : '#22d3ee',
      body: isLight ? '#7c3aed' : '#a78bfa',
      safeFill: isLight ? 'rgba(5, 150, 105, 0.11)' : 'rgba(16, 185, 129, 0.14)',
      targetLine: isLight ? '#059669' : '#10b981',
      hypoLine: isLight ? '#0284c7' : '#38bdf8',
      hyperLine: isLight ? '#dc2626' : '#ef4444',
      crosshair: isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(226, 232, 240, 0.35)'
    };
  }

  handleHover(mx, my, w, h) {
    if (this.samples.length === 0) {
      this.tooltip.classList.add('hidden');
      return;
    }

    const pad = { top: 20, right: 20, bottom: 32, left: 54 };
    const plotW = w - pad.left - pad.right;
    if (mx < pad.left || mx > w - pad.right) {
      this.hoverIndex = null;
      this.tooltip.classList.add('hidden');
      this.draw();
      return;
    }

    const now = Date.now();
    const minT = now - this.windowMinutes * 60 * 1000;
    const hoverEpoch = minT + ((mx - pad.left) / plotW) * (now - minT);

    let nearestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < this.samples.length; i++) {
      const d = Math.abs(this.samples[i].epochMs - hoverEpoch);
      if (d < bestDist) {
        bestDist = d;
        nearestIdx = i;
      }
    }

    this.hoverIndex = nearestIdx;
    const s = this.samples[nearestIdx];
    const timeStr = new Date(s.epochMs).toLocaleTimeString();

    this.tooltip.innerHTML = [
      `<strong>${timeStr}</strong>`,
      `Chamber: <strong>${s.temp.toFixed(2)} °C</strong>`,
      s.bodyTemp !== null && s.bodyTemp !== undefined ? `Body Est: ${s.bodyTemp.toFixed(2)} °C` : null,
      s.humidity !== null && s.humidity !== undefined ? `Humidity: ${s.humidity.toFixed(1)}%` : null,
      `Actuator: ${s.mode} &bull; ${s.direction} (${s.pwm}%)`
    ].filter(Boolean).join('<br/>');

    this.tooltip.classList.remove('hidden');
    const tipX = Math.min(w - 190, Math.max(10, mx + 14));
    const tipY = Math.max(10, Math.min(h - 90, my - 20));
    this.tooltip.style.left = `${tipX}px`;
    this.tooltip.style.top = `${tipY}px`;
    this.draw();
  }

  draw() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);
    const pal = this.getPalette();
    const pad = { top: 20, right: 20, bottom: 32, left: 54 };
    const plotW = Math.max(10, w - pad.left - pad.right);
    const plotH = Math.max(10, h - pad.top - pad.bottom);

    // Dynamic Y range centered around thresholds & visible data
    let minY = Math.min(35.0, this.settings.lowerThreshold - 1.0);
    let maxY = Math.max(39.0, this.settings.upperThreshold + 1.0);
    for (const s of this.samples) {
      if (s.temp - 0.5 < minY) minY = Math.floor((s.temp - 0.5) * 2) / 2;
      if (s.temp + 0.5 > maxY) maxY = Math.ceil((s.temp + 0.5) * 2) / 2;
    }

    const now = Date.now();
    const minT = now - this.windowMinutes * 60 * 1000;

    const mapX = (epoch) => pad.left + ((epoch - minT) / (now - minT)) * plotW;
    const mapY = (val) => pad.top + (1 - (val - minY) / (maxY - minY)) * plotH;

    // Shaded Safe Corridor
    const yUpper = mapY(this.settings.upperThreshold);
    const yLower = mapY(this.settings.lowerThreshold);
    ctx.fillStyle = pal.safeFill;
    ctx.fillRect(pad.left, yUpper, plotW, Math.max(0, yLower - yUpper));

    // Horizontal Grid & Y Labels
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const val = minY + (i / steps) * (maxY - minY);
      const y = mapY(val);
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();

      ctx.fillStyle = pal.axisText;
      ctx.fillText(`${val.toFixed(1)}°`, pad.left - 8, y);
    }

    // Vertical Time Grid & X Labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xTicks = 5;
    for (let i = 0; i <= xTicks; i++) {
      const t = minT + (i / xTicks) * (now - minT);
      const x = mapX(t);
      ctx.strokeStyle = pal.grid;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, h - pad.bottom);
      ctx.stroke();

      const label = new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      ctx.fillStyle = pal.axisText;
      ctx.fillText(label, x, h - pad.bottom + 8);
    }

    // Threshold & Target Reference Lines
    const drawRefLine = (val, color, dash = []) => {
      const y = mapY(val);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.restore();
    };

    drawRefLine(this.settings.upperThreshold, pal.hyperLine, [4, 4]);
    drawRefLine(this.settings.targetTemp, pal.targetLine, [6, 4]);
    drawRefLine(this.settings.lowerThreshold, pal.hypoLine, [4, 4]);

    if (this.samples.length === 0) {
      ctx.fillStyle = pal.axisText;
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for live telemetry packets...', pad.left + plotW / 2, pad.top + plotH / 2);
      return;
    }

    // Clip curves to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    // Body Temp Curve (subtle violet)
    ctx.strokeStyle = pal.body;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let startedBody = false;
    for (const s of this.samples) {
      if (s.bodyTemp === null || s.bodyTemp === undefined) continue;
      const x = mapX(s.epochMs);
      const y = mapY(s.bodyTemp);
      if (!startedBody) {
        ctx.moveTo(x, y);
        startedBody = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (startedBody) ctx.stroke();

    // Chamber Temp Curve (bright cyan)
    ctx.strokeStyle = pal.chamber;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    this.samples.forEach((s, idx) => {
      const x = mapX(s.epochMs);
      const y = mapY(s.temp);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Highlight latest point
    const last = this.samples[this.samples.length - 1];
    const lx = mapX(last.epochMs);
    const ly = mapY(last.temp);
    ctx.fillStyle = pal.chamber;
    ctx.beginPath();
    ctx.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx.fill();

    // Hover Crosshair
    if (this.hoverIndex !== null && this.samples[this.hoverIndex]) {
      const hs = this.samples[this.hoverIndex];
      const hx = mapX(hs.epochMs);
      const hy = mapY(hs.temp);

      ctx.strokeStyle = pal.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, h - pad.bottom);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = pal.chamber;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }
}

window.ThermalTelemetryChart = ThermalTelemetryChart;
