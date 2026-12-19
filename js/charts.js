/**
 * High-DPI Canvas Visualizations for SnoreGuard (Zero External Dependencies).
 *  - Live 0-2000Hz acoustic spectrum highlighting 50-500Hz snore core band
 *  - Live 60s scrolling sound level & adaptive floor trace
 *  - Interactive 24-hour / overnight minute-by-minute panorama heatmap
 *  - Interactive hourly snore duration + dB overlay chart
 *  - Interactive 14-day trend bar chart (click any day to inspect)
 */

import { fmtDurationCn, fmtTimeHM } from './store.js';

const SEV_COLORS = {
  0: '#1b3648',
  1: '#f59e0b',
  2: '#f97316',
  3: '#ef4444',
};

const SEV_LABELS = {
  0: '安静',
  1: '轻度鼾声',
  2: '中度鼾声',
  3: '重度鼾声',
};

function drawRoundRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rad = Array.isArray(r) ? r[0] : r || 0;
  const rr = Math.min(rad, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function setupHiDpi(canvas, cssHeight) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(240, canvas.clientWidth || 600);
  const h = cssHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

export function drawLiveSpectrum(canvas, metrics) {
  const { ctx, w, h } = setupHiDpi(canvas, 132);
  ctx.clearRect(0, 0, w, h);

  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  // Highlight 50-500 Hz primary snore vibration zone (approx bins 1..8 out of 32 for 0-2000Hz)
  const snoreX0 = padL + (50 / 2000) * plotW;
  const snoreX1 = padL + (500 / 2000) * plotW;
  ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
  ctx.fillRect(snoreX0, padT, snoreX1 - snoreX0, plotH);
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(snoreX1, padT);
  ctx.lineTo(snoreX1, padT + plotH);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#fbbf24';
  ctx.font = '10px sans-serif';
  ctx.fillText('鼾声核心频段 50-500Hz', snoreX0 + 4, padT + 10);

  const bins = metrics?.spectrum || new Array(32).fill(0);
  const n = bins.length || 32;
  const gap = 2;
  const barW = Math.max(2, (plotW - gap * (n - 1)) / n);

  for (let i = 0; i < n; i++) {
    const v = Math.max(0, Math.min(1, bins[i] || 0));
    const bh = Math.max(2, v * (plotH - 14));
    const x = padL + i * (barW + gap);
    const y = padT + plotH - bh;
    const freqCenter = ((i + 0.5) / n) * 2000;
    const inSnoreBand = freqCenter >= 50 && freqCenter <= 500;
    if (metrics?.in_burst && inSnoreBand) {
      ctx.fillStyle = '#f97316';
    } else if (inSnoreBand) {
      ctx.fillStyle = '#38bdf8';
    } else {
      ctx.fillStyle = '#475569';
    }
    drawRoundRect(ctx, x, y, barW, bh, [2, 2, 0, 0]);
    ctx.fill();
  }

  // Axis labels
  ctx.fillStyle = '#64748b';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('0 Hz', padL, h - 6);
  ctx.textAlign = 'center';
  ctx.fillText('500 Hz', snoreX1, h - 6);
  ctx.fillText('1 kHz', padL + plotW * 0.5, h - 6);
  ctx.textAlign = 'right';
  ctx.fillText('2 kHz', padL + plotW, h - 6);
  ctx.textAlign = 'left';
}

export function drawLiveWaveform(canvas, history) {
  const { ctx, w, h } = setupHiDpi(canvas, 132);
  ctx.clearRect(0, 0, w, h);

  const padL = 30;
  const padR = 8;
  const padT = 10;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const minDb = 15;
  const maxDb = 85;
  const yForDb = (db) => padT + plotH - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * plotH;

  // Grid lines
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#64748b';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'right';
  for (const db of [20, 40, 60, 80]) {
    const y = yForDb(db);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(`${db}`, padL - 4, y + 3);
  }
  ctx.textAlign = 'left';

  if (!history.length) {
    ctx.fillStyle = '#475569';
    ctx.font = '12px sans-serif';
    ctx.fillText('点击上方「开始监测」查看实时声强与底噪追踪曲线', padL + 10, padT + plotH / 2);
    return;
  }

  const maxPts = 120;
  const pts = history.slice(-maxPts);
  const stepX = plotW / Math.max(1, maxPts - 1);
  const xOffset = padL + (maxPts - pts.length) * stepX;

  // Highlight snore burst vertical bands
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].in_burst) {
      const x = xOffset + i * stepX;
      ctx.fillStyle = 'rgba(249, 115, 22, 0.22)';
      ctx.fillRect(x - stepX * 0.5, padT, Math.max(stepX, 2), plotH);
    }
  }

  // Noise floor dashed line
  ctx.strokeStyle = '#94a3b8';
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = xOffset + i * stepX;
    const y = yForDb(p.noise_floor_db);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // Current dB curve
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = xOffset + i * stepX;
    const y = yForDb(p.rel_db);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = '10px sans-serif';
  ctx.fillText('虚线: 自适应环境底噪', padL + 4, h - 6);
  ctx.textAlign = 'right';
  ctx.fillText('橙色高亮: 检测到鼾声脉冲', padL + plotW, h - 6);
  ctx.textAlign = 'left';
}

export class TimelineHeatmapChart {
  constructor(canvas, tooltipEl) {
    this.canvas = canvas;
    this.tooltipEl = tooltipEl;
    this.report = null;
    this._minMap = new Map();
    this._meta = null;
    this._bindEvents();
  }

  _bindEvents() {
    const showAt = (clientX, clientY) => {
      if (!this._meta || !this.report) return;
      const rect = this.canvas.getBoundingClientRect();
      const rx = clientX - rect.left;
      const { padL, plotW, totalMins, startMin } = this._meta;
      if (rx < padL || rx > padL + plotW) {
        this.tooltipEl.style.display = 'none';
        return;
      }
      const idx = Math.min(totalMins - 1, Math.max(0, Math.floor(((rx - padL) / plotW) * totalMins)));
      const mts = startMin + idx * 60;
      const m = this._minMap.get(mts);
      const timeStr = fmtTimeHM(mts);

      let html = `<div style="font-weight:600;margin-bottom:3px;">${timeStr} – ${fmtTimeHM(mts + 60)}</div>`;
      if (!m || m.monitoring_sec <= 0) {
        html += `<div style="color:#94a3b8;">未开启监测</div>`;
      } else {
        const sevColor = SEV_COLORS[m.max_severity] || '#38bdf8';
        html += `<div>状态：<span style="color:${sevColor};font-weight:600;">${SEV_LABELS[m.max_severity] || '安静'}</span></div>`;
        html += `<div>鼾声：${m.snore_count} 次 · 累计 ${m.snore_duration_sec.toFixed(1)} 秒</div>`;
        html += `<div>峰值 ${m.peak_db.toFixed(1)} dB · 底噪 ${m.ambient_db.toFixed(1)} dB</div>`;
        html += `<div style="color:#64748b;font-size:11px;">有效监测 ${Math.round(m.monitoring_sec)}s</div>`;
      }

      this.tooltipEl.innerHTML = html;
      this.tooltipEl.style.display = 'block';
      const tipW = this.tooltipEl.offsetWidth || 180;
      const left = Math.min(rect.width - tipW - 6, Math.max(6, rx - tipW / 2));
      this.tooltipEl.style.left = `${left}px`;
      this.tooltipEl.style.top = `${Math.max(4, clientY - rect.top - 86)}px`;
    };

    this.canvas.addEventListener('mousemove', (e) => showAt(e.clientX, e.clientY));
    this.canvas.addEventListener('touchstart', (e) => {
      if (e.touches[0]) showAt(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    this.canvas.addEventListener('touchmove', (e) => {
      if (e.touches[0]) showAt(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    this.canvas.addEventListener('mouseleave', () => {
      this.tooltipEl.style.display = 'none';
    });
  }

  render(report) {
    this.report = report;
    const { ctx, w, h } = setupHiDpi(this.canvas, 118);
    ctx.clearRect(0, 0, w, h);
    if (!report) return;

    const padL = 10;
    const padR = 10;
    const stripY = 12;
    const stripH = 68;
    const plotW = w - padL - padR;

    const startMin = report.window.start_ts;
    const endMin = report.window.end_ts;
    const totalMins = Math.max(60, Math.round((endMin - startMin) / 60));
    this._minMap = new Map((report.minutes || []).map((m) => [m.minute_ts, m]));
    this._meta = { padL, plotW, totalMins, startMin };

    // Background track (unmonitored)
    ctx.fillStyle = '#0b1222';
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    drawRoundRect(ctx, padL, stripY, plotW, stripH, 8);
    ctx.fill();
    ctx.stroke();

    // Subtle diagonal hatch hint for unmonitored track
    const slotW = plotW / totalMins;
    for (let i = 0; i < totalMins; i++) {
      const m = this._minMap.get(startMin + i * 60);
      if (!m || m.monitoring_sec <= 0) continue;
      const x = padL + i * slotW;
      const bw = Math.max(slotW + 0.35, 1.1);
      // Base monitored teal strip
      ctx.fillStyle = '#132a3b';
      ctx.fillRect(x, stripY + 1, bw, stripH - 2);

      // Snore intensity bar scaled by snore duration inside that minute
      if (m.snore_count > 0 || m.max_severity > 0) {
        const sev = Math.max(1, m.max_severity || 1);
        const ratio = Math.max(0.28, Math.min(1.0, (m.snore_duration_sec || 3) / 28.0));
        const bh = (stripH - 6) * ratio;
        ctx.fillStyle = SEV_COLORS[sev];
        ctx.fillRect(x, stripY + stripH - 2 - bh, Math.max(bw, 1.8), bh);
      }
    }

    // Hour vertical grid ticks & labels
    const nHours = Math.round(totalMins / 60);
    const labelStep = w < 520 ? (nHours > 16 ? 4 : 2) : (nHours > 16 ? 2 : 1);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = '#94a3b8';
    for (let hr = 0; hr <= nHours; hr++) {
      const x = padL + (hr / nHours) * plotW;
      ctx.strokeStyle = hr % labelStep === 0 ? 'rgba(148,163,184,0.28)' : 'rgba(148,163,184,0.08)';
      ctx.beginPath();
      ctx.moveTo(x, stripY);
      ctx.lineTo(x, stripY + stripH + (hr % labelStep === 0 ? 6 : 0));
      ctx.stroke();

      if (hr % labelStep === 0) {
        const lbl = fmtTimeHM(startMin + hr * 3600);
        ctx.textAlign = hr === 0 ? 'left' : hr === nHours ? 'right' : 'center';
        ctx.fillText(lbl, x, stripY + stripH + 22);
      }
    }
    ctx.textAlign = 'left';
  }
}

export class HourlyChart {
  constructor(canvas, tooltipEl) {
    this.canvas = canvas;
    this.tooltipEl = tooltipEl;
    this.hourly = [];
    this._meta = null;
    this._bindEvents();
  }

  _bindEvents() {
    const showAt = (clientX, clientY) => {
      if (!this._meta || !this.hourly.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const rx = clientX - rect.left;
      const { padL, plotW, colW } = this._meta;
      if (rx < padL || rx > padL + plotW) {
        this.tooltipEl.style.display = 'none';
        return;
      }
      const idx = Math.min(this.hourly.length - 1, Math.max(0, Math.floor((rx - padL) / colW)));
      const item = this.hourly[idx];
      this.tooltipEl.innerHTML =
        `<div style="font-weight:600;margin-bottom:3px;">${item.label} 时段</div>` +
        `<div>打鼾时长：<b>${fmtDurationCn(item.snore_sec)}</b>（${item.snore_count} 次）</div>` +
        `<div>峰值：${item.peak_db.toFixed(1)} dB · 底噪：${item.ambient_db.toFixed(1)} dB</div>` +
        `<div style="color:#94a3b8;font-size:11px;">有效监测 ${item.monitoring_min.toFixed(1)} 分钟</div>`;
      this.tooltipEl.style.display = 'block';
      const tipW = this.tooltipEl.offsetWidth || 180;
      this.tooltipEl.style.left = `${Math.min(rect.width - tipW - 6, Math.max(6, rx - tipW / 2))}px`;
      this.tooltipEl.style.top = `${Math.max(4, clientY - rect.top - 86)}px`;
    };
    this.canvas.addEventListener('mousemove', (e) => showAt(e.clientX, e.clientY));
    this.canvas.addEventListener('touchstart', (e) => {
      if (e.touches[0]) showAt(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    this.canvas.addEventListener('touchmove', (e) => {
      if (e.touches[0]) showAt(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    this.canvas.addEventListener('mouseleave', () => {
      this.tooltipEl.style.display = 'none';
    });
  }

  render(hourly) {
    this.hourly = hourly || [];
    const { ctx, w, h } = setupHiDpi(this.canvas, 210);
    ctx.clearRect(0, 0, w, h);
    if (!this.hourly.length) return;

    const padL = 36;
    const padR = 34;
    const padT = 18;
    const padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const n = this.hourly.length;
    const colW = plotW / n;
    this._meta = { padL, plotW, colW };

    const maxSnoreMin = Math.max(2, ...this.hourly.map((x) => x.snore_min || 0));

    // Horizontal grid
    ctx.strokeStyle = '#1e293b';
    ctx.fillStyle = '#64748b';
    ctx.font = '10px sans-serif';
    for (let g = 0; g <= 4; g++) {
      const y = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      const v = ((4 - g) / 4) * maxSnoreMin;
      ctx.textAlign = 'right';
      ctx.fillText(`${v.toFixed(0)}m`, padL - 5, y + 3);
      const dbLbl = Math.round(20 + ((4 - g) / 4) * 65);
      ctx.textAlign = 'left';
      ctx.fillText(`${dbLbl}dB`, padL + plotW + 4, y + 3);
    }

    // Bars for snore duration
    const labelStep = w < 480 ? 4 : n > 16 ? 2 : 1;
    this.hourly.forEach((item, idx) => {
      const x = padL + idx * colW + colW * 0.16;
      const bw = Math.max(3, colW * 0.68);
      const bh = (item.snore_min / maxSnoreMin) * plotH;
      const y = padT + plotH - bh;

      if (item.snore_min > 0) {
        ctx.fillStyle = SEV_COLORS[Math.max(1, item.max_severity)] || '#f59e0b';
        drawRoundRect(ctx, x, y, bw, Math.max(2, bh), [4, 4, 0, 0]);
        ctx.fill();
      } else if (item.monitoring_min > 0) {
        ctx.fillStyle = '#132a3b';
        ctx.fillRect(x, padT + plotH - 3, bw, 3);
      }

      if (idx % labelStep === 0) {
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText(item.label.slice(0, 2), padL + (idx + 0.5) * colW, h - 8);
      }
    });

    // Peak dB overlay curve (right axis: 20..85 dB)
    const yDb = (db) => padT + plotH - ((Math.max(20, Math.min(85, db)) - 20) / 65) * plotH;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    let started = false;
    this.hourly.forEach((item, idx) => {
      if (item.monitoring_min <= 0) {
        started = false;
        return;
      }
      const x = padL + (idx + 0.5) * colW;
      const y = yDb(item.peak_db);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();

    // Ambient noise floor dashed overlay
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    started = false;
    this.hourly.forEach((item, idx) => {
      if (item.ambient_db <= 0) {
        started = false;
        return;
      }
      const x = padL + (idx + 0.5) * colW;
      const y = yDb(item.ambient_db);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.textAlign = 'left';
  }
}

export class TrendsChart {
  constructor(canvas, onSelectDate) {
    this.canvas = canvas;
    this.onSelectDate = onSelectDate;
    this.trends = [];
    this.selectedDate = null;
    this._meta = null;
    this.canvas.style.cursor = 'pointer';
    this.canvas.addEventListener('click', (e) => {
      if (!this._meta || !this.trends.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const rx = e.clientX - rect.left;
      const { padL, colW } = this._meta;
      const idx = Math.floor((rx - padL) / colW);
      if (idx >= 0 && idx < this.trends.length) {
        this.onSelectDate(this.trends[idx].date);
      }
    });
  }

  render(trends, selectedDate) {
    this.trends = trends || [];
    this.selectedDate = selectedDate;
    const { ctx, w, h } = setupHiDpi(this.canvas, 210);
    ctx.clearRect(0, 0, w, h);
    if (!this.trends.length) return;

    const padL = 34;
    const padR = 10;
    const padT = 22;
    const padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const n = this.trends.length;
    const colW = plotW / n;
    this._meta = { padL, colW };

    const maxMin = Math.max(5, ...this.trends.map((d) => d.snore_min || 0));

    // Grid
    ctx.strokeStyle = '#1e293b';
    ctx.fillStyle = '#64748b';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'right';
    for (let g = 0; g <= 4; g++) {
      const y = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(((4 - g) / 4) * maxMin)}m`, padL - 5, y + 3);
    }

    const gradeColor = { quiet: '#10b981', mild: '#f59e0b', moderate: '#f97316', severe: '#ef4444' };
    const stepLbl = n > 10 && w < 440 ? 2 : 1;

    this.trends.forEach((d, idx) => {
      const x = padL + idx * colW + colW * 0.18;
      const bw = Math.max(6, colW * 0.64);
      const isSelected = d.date === selectedDate;

      if (isSelected) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
        ctx.fillRect(padL + idx * colW + 1, padT - 4, colW - 2, plotH + 8);
      }

      const bh = (d.snore_min / maxMin) * plotH;
      const y = padT + plotH - bh;
      ctx.fillStyle = d.monitoring_min > 0 ? gradeColor[d.grade] || '#38bdf8' : '#1e293b';
      drawRoundRect(ctx, x, y, bw, Math.max(3, bh), [4, 4, 0, 0]);
      ctx.fill();

      if (d.monitoring_min > 0) {
        ctx.fillStyle = isSelected ? '#f8fafc' : '#94a3b8';
        ctx.textAlign = 'center';
        ctx.font = '10px sans-serif';
        ctx.fillText(`${d.snore_score}`, x + bw / 2, Math.max(12, y - 5));
      }

      if (idx % stepLbl === 0 || isSelected) {
        ctx.fillStyle = isSelected ? '#38bdf8' : '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText(d.label, x + bw / 2, h - 8);
      }
    });
    ctx.textAlign = 'left';
  }
}
