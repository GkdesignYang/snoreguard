/**
 * SnoreGuard Dual Storage Layer:
 *  - LocalStore: Offline-first IndexedDB storage for standalone cross-platform PWA mode
 *  - DaemonApi:  REST client for the Python 24/7 background daemon
 * Zero raw audio is ever stored or transmitted.
 */

const DB_NAME = 'SnoreGuardDB';
const DB_VERSION = 1;

export function fmtDurationCn(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}小时${m}分`;
  if (m > 0) return `${m}分${r}秒`;
  return `${r}秒`;
}

export function fmtTimeHM(tsSec) {
  const d = new Date(tsSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtTimeHMS(tsSec) {
  const d = new Date(tsSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function todayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getWindowBounds(dateStr, mode = 'day') {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (mode === 'night') {
    const start = new Date(y, m - 1, d - 1, 21, 0, 0, 0);
    const end = new Date(y, m - 1, d, 11, 0, 0, 0);
    const label = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')} 21:00 至 ${dateStr} 11:00 夜间睡眠`;
    return { startTs: start.getTime() / 1000, endTs: end.getTime() / 1000, label };
  }
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
  return { startTs: start.getTime() / 1000, endTs: end.getTime() / 1000, label: `${dateStr} 全天 24 小时` };
}

export function computeSnoreScore(snoreDurationSec, monitoringSec, severityCounts, episodeCount) {
  if (snoreDurationSec <= 0 || monitoringSec <= 0) return { score: 0, grade: 'quiet' };
  const snoreMin = snoreDurationSec / 60.0;
  const mild = severityCounts.mild || 0;
  const mod = severityCounts.moderate || 0;
  const sev = severityCounts.severe || 0;
  const totalEv = Math.max(1, mild + mod + sev);

  const durPart = 55.0 * (1.0 - Math.exp(-snoreMin / 35.0));
  const avgSev = (1.0 * mild + 2.0 * mod + 3.0 * sev) / totalEv;
  const sevPart = 30.0 * ((avgSev - 1.0) / 2.0) * Math.min(1.0, snoreMin / 2.0 + 0.25);
  const epPart = 15.0 * Math.min(1.0, episodeCount / 10.0);

  const score = Math.round(Math.max(1, Math.min(100, durPart + sevPart + epPart)));
  const grade = score < 25 ? 'mild' : score < 55 ? 'moderate' : 'severe';
  return { score, grade };
}

export function groupEventsIntoEpisodes(events, gapSec = 60.0) {
  if (!events.length) return [];
  const ordered = [...events].sort((a, b) => a.start_ts - b.start_ts);
  const episodes = [];
  let cur = [ordered[0]];

  const closeBatch = (batch) => {
    const startTs = batch[0].start_ts;
    const endTs = batch[batch.length - 1].end_ts;
    const spanSec = Math.max(endTs - startTs, batch[0].duration_sec);
    const activeSec = batch.reduce((a, e) => a + e.duration_sec, 0);
    const peakDb = Math.max(...batch.map((e) => e.peak_db));
    const maxSev = Math.max(...batch.map((e) => e.severity));
    const avgConf = batch.reduce((a, e) => a + e.confidence, 0) / batch.length;
    const avgRhythm = batch.reduce((a, e) => a + (e.rhythm_score || 0), 0) / batch.length;
    return {
      start_ts: Math.round(startTs * 100) / 100,
      end_ts: Math.round(endTs * 100) / 100,
      span_sec: Math.round(spanSec * 10) / 10,
      snore_active_sec: Math.round(activeSec * 10) / 10,
      snore_count: batch.length,
      peak_db: Math.round(peakDb * 10) / 10,
      max_severity: maxSev,
      avg_confidence: Math.round(avgConf * 1000) / 1000,
      avg_rhythm: Math.round(avgRhythm * 1000) / 1000,
    };
  };

  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].start_ts - cur[cur.length - 1].end_ts <= gapSec) {
      cur.push(ordered[i]);
    } else {
      episodes.push(closeBatch(cur));
      cur = [ordered[i]];
    }
  }
  episodes.push(closeBatch(cur));
  return episodes;
}

export function buildWindowReport(minutes, events, startTs, endTs, label = '', gapSec = 60.0) {
  const startMin = Math.floor(startTs / 60) * 60;
  const endMin = Math.ceil(endTs / 60) * 60;
  const episodes = groupEventsIntoEpisodes(events, gapSec);

  const nHours = Math.max(1, Math.round((endMin - startMin) / 3600));
  const minByHour = Array.from({ length: nHours }, () => []);
  for (const m of minutes) {
    const idx = Math.floor((m.minute_ts - startMin) / 3600);
    if (idx >= 0 && idx < nHours) minByHour[idx].push(m);
  }

  const hourly = [];
  for (let idx = 0; idx < nHours; idx++) {
    const hTs = startMin + idx * 3600;
    const bucket = minByHour[idx];
    const monSec = bucket.reduce((a, x) => a + (x.monitoring_sec || 0), 0);
    const snoreSec = bucket.reduce((a, x) => a + (x.snore_duration_sec || 0), 0);
    const snoreCnt = bucket.reduce((a, x) => a + (x.snore_count || 0), 0);
    const peakDb = bucket.length ? Math.max(...bucket.map((x) => x.peak_db || 0)) : 0;
    const ambVals = bucket.map((x) => x.ambient_db || 0).filter((v) => v > 0);
    const ambDb = ambVals.length ? ambVals.reduce((a, b) => a + b, 0) / ambVals.length : 0;
    const maxSev = bucket.length ? Math.max(...bucket.map((x) => x.max_severity || 0)) : 0;
    hourly.push({
      hour_ts: hTs,
      label: fmtTimeHM(hTs),
      monitoring_min: Math.round((monSec / 60) * 10) / 10,
      snore_sec: Math.round(snoreSec * 10) / 10,
      snore_min: Math.round((snoreSec / 60) * 100) / 100,
      snore_count: snoreCnt,
      peak_db: Math.round(peakDb * 10) / 10,
      ambient_db: Math.round(ambDb * 10) / 10,
      max_severity: maxSev,
    });
  }

  const monitoringSec = minutes.reduce((a, m) => a + (m.monitoring_sec || 0), 0);
  const snoreCount = events.length || minutes.reduce((a, m) => a + (m.snore_count || 0), 0);
  const snoreDurationSec = events.length
    ? events.reduce((a, e) => a + (e.duration_sec || 0), 0)
    : minutes.reduce((a, m) => a + (m.snore_duration_sec || 0), 0);
  const snorePercent = monitoringSec > 0 ? Math.round((10000 * snoreDurationSec) / monitoringSec) / 100 : 0;

  const sevCounts = { mild: 0, moderate: 0, severe: 0 };
  for (const e of events) {
    if (e.severity >= 3) sevCounts.severe++;
    else if (e.severity === 2) sevCounts.moderate++;
    else sevCounts.mild++;
  }

  let longestEp = null;
  for (const ep of episodes) {
    if (!longestEp || ep.span_sec > longestEp.span_sec) longestEp = ep;
  }

  const peakDb = Math.max(
    0,
    ...events.map((e) => e.peak_db || 0),
    ...minutes.map((m) => m.peak_db || 0)
  );
  const ambVals = minutes.map((m) => m.ambient_db || 0).filter((v) => v > 0);
  const avgAmbient = ambVals.length ? ambVals.reduce((a, b) => a + b, 0) / ambVals.length : 0;
  const { score, grade } = computeSnoreScore(snoreDurationSec, monitoringSec, sevCounts, episodes.length);

  return {
    label,
    window: {
      start_ts: startMin,
      end_ts: endMin,
      start_iso: new Date(startMin * 1000).toLocaleString('zh-CN', { hour12: false }),
      end_iso: new Date(endMin * 1000).toLocaleString('zh-CN', { hour12: false }),
    },
    summary: {
      snore_score: score,
      grade,
      monitoring_sec: Math.round(monitoringSec * 10) / 10,
      snore_count: snoreCount,
      snore_duration_sec: Math.round(snoreDurationSec * 10) / 10,
      snore_percent: snorePercent,
      episode_count: episodes.length,
      longest_episode: longestEp,
      peak_db: Math.round(peakDb * 10) / 10,
      avg_ambient_db: Math.round(avgAmbient * 10) / 10,
      severity_counts: sevCounts,
    },
    hourly,
    minutes,
    episodes,
    events_count: events.length,
  };
}

export class LocalStore {
  constructor() {
    this._dbPromise = null;
  }

  _open() {
    if (this._dbPromise) return this._dbPromise;
    this._dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('minutes')) {
          db.createObjectStore('minutes', { keyPath: 'minute_ts' });
        }
        if (!db.objectStoreNames.contains('events')) {
          db.createObjectStore('events', { keyPath: 'start_ts' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this._dbPromise;
  }

  async upsertMinute(rec) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('minutes', 'readwrite');
      const store = tx.objectStore('minutes');
      const getReq = store.get(rec.minute_ts);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        const merged = prev
          ? {
              minute_ts: rec.minute_ts,
              monitoring_sec: Math.min(60, Math.max(prev.monitoring_sec || 0, rec.monitoring_sec || 0)),
              ambient_db: rec.ambient_db > 0 ? rec.ambient_db : prev.ambient_db || 0,
              peak_db: Math.max(prev.peak_db || 0, rec.peak_db || 0),
              snore_count: Math.max(prev.snore_count || 0, rec.snore_count || 0),
              snore_duration_sec: Math.max(prev.snore_duration_sec || 0, rec.snore_duration_sec || 0),
              max_severity: Math.max(prev.max_severity || 0, rec.max_severity || 0),
              avg_confidence: Math.max(prev.avg_confidence || 0, rec.avg_confidence || 0),
              source: rec.source || prev.source || 'web',
            }
          : { ...rec, source: rec.source || 'web' };
        store.put(merged);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async addEvents(events) {
    if (!events || !events.length) return;
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readwrite');
      const store = tx.objectStore('events');
      for (const ev of events) {
        store.put({ ...ev, source: ev.source || 'web' });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getRange(storeName, startKey, endKey) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const range = IDBKeyRange.bound(startKey, endKey, false, true);
      const req = store.getAll(range);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async getWindowReport(startTs, endTs, label = '') {
    const startMin = Math.floor(startTs / 60) * 60;
    const endMin = Math.ceil(endTs / 60) * 60;
    const [minutes, events] = await Promise.all([
      this.getRange('minutes', startMin, endMin),
      this.getRange('events', startTs, endTs),
    ]);
    return buildWindowReport(minutes, events, startTs, endTs, label);
  }

  async getDailyTrends(days = 14) {
    const now = new Date();
    const anchor = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const out = [];
    for (let off = days - 1; off >= 0; off--) {
      const s = new Date(anchor.getTime() - off * 86400000);
      const e = new Date(s.getTime() + 86400000);
      const rep = await this.getWindowReport(s.getTime() / 1000, e.getTime() / 1000);
      const sum = rep.summary;
      const dateStr = `${s.getFullYear()}-${String(s.getMonth() + 1).padStart(2, '0')}-${String(s.getDate()).padStart(2, '0')}`;
      out.push({
        date: dateStr,
        label: `${String(s.getMonth() + 1).padStart(2, '0')}/${String(s.getDate()).padStart(2, '0')}`,
        snore_score: sum.snore_score,
        grade: sum.grade,
        monitoring_min: Math.round((sum.monitoring_sec / 60) * 10) / 10,
        snore_min: Math.round((sum.snore_duration_sec / 60) * 10) / 10,
        snore_count: sum.snore_count,
        episode_count: sum.episode_count,
        peak_db: sum.peak_db,
      });
    }
    return out;
  }

  async exportBundle(days = 30) {
    const endTs = Date.now() / 1000 + 60;
    const startTs = endTs - days * 86400;
    const [minutes, events] = await Promise.all([
      this.getRange('minutes', Math.floor(startTs / 60) * 60, Math.ceil(endTs / 60) * 60),
      this.getRange('events', startTs, endTs),
    ]);
    return { minutes, events };
  }

  async importBundle(minutes, events) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['minutes', 'events'], 'readwrite');
      const mStore = tx.objectStore('minutes');
      const eStore = tx.objectStore('events');
      for (const m of minutes || []) mStore.put(m);
      for (const e of events || []) eStore.put(e);
      tx.oncomplete = () => resolve({ minutes: (minutes || []).length, events: (events || []).length });
      tx.onerror = () => reject(tx.error);
    });
  }

  async pruneOld(retentionDays = 90) {
    const cutoff = Date.now() / 1000 - retentionDays * 86400;
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['minutes', 'events'], 'readwrite');
      tx.objectStore('minutes').delete(IDBKeyRange.upperBound(Math.floor(cutoff)));
      tx.objectStore('events').delete(IDBKeyRange.upperBound(cutoff));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async clearAll() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['minutes', 'events'], 'readwrite');
      tx.objectStore('minutes').clear();
      tx.objectStore('events').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async seedDemoHistory(days = 7) {
    let seed = 202612;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const now = new Date();
    const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const minutes = [];
    const events = [];

    for (let dOff = days - 1; dOff >= 0; dOff--) {
      const dayStart = new Date(today0.getTime() - dOff * 86400000);
      const dayEnd = dOff === 0 ? now : new Date(dayStart.getTime() + 86400000);
      const totalMins = Math.floor((dayEnd.getTime() - dayStart.getTime()) / 60000);

      const nEps = 3 + Math.floor(rand() * 3);
      const eps = [];
      for (let i = 0; i < nEps; i++) {
        const mStart = rand() < 0.75 ? 25 + Math.floor(rand() * 360) : 1340 + Math.floor(rand() * 80);
        const span = 8 + Math.floor(rand() * 20);
        const r = rand();
        const sev = r < 0.42 ? 1 : r < 0.8 ? 2 : 3;
        eps.push([mStart, mStart + span, sev]);
      }

      for (let mIdx = 0; mIdx < totalMins; mIdx++) {
        const mts = Math.floor(dayStart.getTime() / 1000) + mIdx * 60;
        const hour = Math.floor(mIdx / 60) % 24;
        const isNight = hour < 7 || hour >= 22;
        const amb = (isNight ? 27.5 : 37.0) + (rand() * 4.5 - 2.0);
        let peak = amb + 1.5 + rand() * 4.0;
        let snoreCnt = 0;
        let snoreDur = 0;
        let maxSev = 0;
        let confSum = 0;

        let activeSev = 0;
        for (const [ws, we, sv] of eps) {
          if (mIdx >= ws && mIdx <= we) activeSev = Math.max(activeSev, sv);
        }

        if (activeSev > 0 && rand() < 0.85) {
          const breaths = 6 + Math.floor(rand() * 7);
          let cursor = mts + 1 + rand() * 3;
          for (let b = 0; b < breaths && cursor < mts + 57; b++) {
            const dur = 0.75 + rand() * 0.8;
            const sev = Math.min(3, Math.max(1, activeSev + (rand() < 0.2 ? -1 : 0)));
            const snr = sev === 1 ? 10 + rand() * 5.5 : sev === 2 ? 16.5 + rand() * 7.5 : 25.5 + rand() * 9.5;
            const evPeak = amb + snr;
            const conf = 0.75 + rand() * 0.21;
            const rhythm = 0.72 + rand() * 0.25;
            events.push({
              start_ts: Math.round(cursor * 1000) / 1000,
              end_ts: Math.round((cursor + dur) * 1000) / 1000,
              duration_sec: Math.round(dur * 100) / 100,
              peak_db: Math.round(evPeak * 10) / 10,
              peak_snr_db: Math.round(snr * 10) / 10,
              noise_floor_db: Math.round(amb * 10) / 10,
              confidence: Math.round(conf * 1000) / 1000,
              rhythm_score: Math.round(rhythm * 1000) / 1000,
              severity: sev,
              avg_centroid_hz: Math.round((190 + rand() * 210) * 10) / 10,
              avg_low_ratio: Math.round((0.58 + rand() * 0.28) * 1000) / 1000,
              source: 'sim',
            });
            snoreCnt++;
            snoreDur += dur;
            peak = Math.max(peak, evPeak);
            maxSev = Math.max(maxSev, sev);
            confSum += conf;
            cursor += 3.6 + rand() * 1.6;
          }
        }

        minutes.push({
          minute_ts: mts,
          monitoring_sec: 60,
          ambient_db: Math.round(amb * 10) / 10,
          peak_db: Math.round(peak * 10) / 10,
          snore_count: snoreCnt,
          snore_duration_sec: Math.round(snoreDur * 100) / 100,
          max_severity: maxSev,
          avg_confidence: snoreCnt ? Math.round((confSum / snoreCnt) * 1000) / 1000 : 0,
          source: 'sim',
        });
      }
    }

    return this.importBundle(minutes, events);
  }
}

export function reportToCsv(report) {
  const rows = [
    [
      'local_time',
      'minute_ts',
      'monitoring_sec',
      'ambient_db',
      'peak_db',
      'snore_count',
      'snore_duration_sec',
      'max_severity',
      'avg_confidence',
      'source',
    ],
  ];
  for (const m of report.minutes || []) {
    const d = new Date(m.minute_ts * 1000);
    const tsStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${fmtTimeHM(m.minute_ts)}`;
    rows.push([
      tsStr,
      m.minute_ts,
      m.monitoring_sec,
      m.ambient_db,
      m.peak_db,
      m.snore_count,
      m.snore_duration_sec,
      m.max_severity,
      m.avg_confidence,
      m.source || 'web',
    ]);
  }
  return '\ufeff' + rows.map((r) => r.join(',')).join('\n');
}

export function reportToStandaloneHtml(report, title = 'SnoreGuard 24小时鼾声监测报告') {
  const s = report.summary;
  const win = report.window;
  const sevColors = { 0: '#1e3a4c', 1: '#f59e0b', 2: '#f97316', 3: '#ef4444' };
  const gradeMap = {
    quiet: ['安静无鼾', '#10b981'],
    mild: ['轻度鼾声', '#f59e0b'],
    moderate: ['中度鼾声', '#f97316'],
    severe: ['重度鼾声', '#ef4444'],
  };
  const [gradeLabel, gradeColor] = gradeMap[s.grade] || ['未知', '#94a3b8'];

  const totalMins = Math.max(60, Math.round((win.end_ts - win.start_ts) / 60));
  const minMap = new Map((report.minutes || []).map((m) => [m.minute_ts, m]));
  const svgW = 960;
  const stripH = 56;
  const slotW = svgW / totalMins;
  let rects = '';
  for (let i = 0; i < totalMins; i++) {
    const m = minMap.get(win.start_ts + i * 60);
    if (!m || m.monitoring_sec <= 0) continue;
    rects += `<rect x="${(i * slotW).toFixed(2)}" y="4" width="${Math.max(slotW, 0.9).toFixed(2)}" height="${stripH - 8}" fill="${sevColors[m.max_severity] || '#1e3a4c'}"/>`;
  }
  let ticks = '';
  const stepH = Math.max(1, Math.floor(totalMins / 60 / 12));
  for (let h = 0; h <= totalMins / 60; h += stepH) {
    const x = ((h * 60) / totalMins) * svgW;
    ticks += `<line x1="${x.toFixed(1)}" y1="${stripH}" x2="${x.toFixed(1)}" y2="${stripH + 6}" stroke="#64748b"/>` +
      `<text x="${Math.min(svgW - 22, Math.max(16, x)).toFixed(1)}" y="${stripH + 20}" fill="#94a3b8" font-size="11" text-anchor="middle">${fmtTimeHM(win.start_ts + h * 3600)}</text>`;
  }

  const maxMin = Math.max(1, ...(report.hourly || []).map((h) => h.snore_min || 0));
  const barH = 150;
  const colW = svgW / Math.max(1, (report.hourly || []).length);
  let bars = '';
  (report.hourly || []).forEach((h, idx) => {
    const bh = (h.snore_min / maxMin) * (barH - 24);
    const x = idx * colW + colW * 0.16;
    const bw = colW * 0.68;
    const y = barH - bh;
    const color = h.snore_min > 0 ? sevColors[h.max_severity] || '#38bdf8' : '#1e293b';
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(bh, 2).toFixed(1)}" rx="3" fill="${color}"/>`;
    if (h.snore_min > 0) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${Math.max(12, y - 4).toFixed(1)}" fill="#e2e8f0" font-size="10" text-anchor="middle">${h.snore_min.toFixed(1)}m</text>`;
    if (idx % 2 === 0) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${barH + 16}" fill="#94a3b8" font-size="10" text-anchor="middle">${h.label}</text>`;
  });

  const sevBadge = { 1: '轻度', 2: '中度', 3: '重度' };
  const rows = (report.episodes || []).length
    ? report.episodes
        .map(
          (ep, i) =>
            `<tr><td>#${i + 1}</td><td>${fmtTimeHMS(ep.start_ts)} – ${fmtTimeHMS(ep.end_ts)}</td>` +
            `<td>${fmtDurationCn(ep.span_sec)}</td><td>${ep.snore_count} 次 (${fmtDurationCn(ep.snore_active_sec)})</td>` +
            `<td>${ep.peak_db.toFixed(1)} dB</td><td>${Math.round(ep.avg_rhythm * 100)}%</td><td>${sevBadge[ep.max_severity] || ''}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:20px;">该时段内未检测到确认的鼾声发作段</td></tr>';

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#0b1120;color:#e2e8f0;margin:0;padding:24px}.wrap{max-width:1000px;margin:0 auto}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:16px 0}.card,.panel{background:#111827;border:1px solid #1e293b;border-radius:12px;padding:14px 16px;margin-bottom:14px}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px;border-bottom:1px solid #1e293b}th{color:#94a3b8}@media print{body{background:#fff;color:#0f172a}.card,.panel{background:#fff;border-color:#cbd5e1}}</style></head>
<body><div class="wrap"><h1>${title}</h1><p style="color:#94a3b8">监测时段：${win.start_iso} 至 ${win.end_iso} · 🔒 全程未保存任何原始音频</p>
<div class="grid"><div class="card"><div>综合评分</div><div style="font-size:24px;font-weight:700;color:${gradeColor}">${s.snore_score}/100 · ${gradeLabel}</div></div>
<div class="card"><div>累计打鼾</div><div style="font-size:24px;font-weight:700">${fmtDurationCn(s.snore_duration_sec)}</div><div style="color:#94a3b8;font-size:12px">占比 ${s.snore_percent}%</div></div>
<div class="card"><div>有效监测</div><div style="font-size:24px;font-weight:700">${fmtDurationCn(s.monitoring_sec)}</div><div style="color:#94a3b8;font-size:12px">底噪 ${s.avg_ambient_db} dB</div></div>
<div class="card"><div>鼾声 / 发作段</div><div style="font-size:24px;font-weight:700">${s.snore_count} 次</div><div style="color:#94a3b8;font-size:12px">${s.episode_count} 段 · 峰值 ${s.peak_db} dB</div></div></div>
<div class="panel"><h3>24小时全景热力时间轴</h3><svg viewBox="0 0 ${svgW} ${stripH + 26}" width="100%"><rect x="0" y="4" width="${svgW}" height="${stripH - 8}" rx="6" fill="#0f172a" stroke="#334155"/>${rects}${ticks}</svg></div>
<div class="panel"><h3>分小时打鼾时长（分钟）</h3><svg viewBox="0 0 ${svgW} ${barH + 24}" width="100%"><line x1="0" y1="${barH}" x2="${svgW}" y2="${barH}" stroke="#334155"/>${bars}</svg></div>
<div class="panel"><h3>鼾声发作段明细</h3><table><thead><tr><th>#</th><th>时间段</th><th>跨度</th><th>次数</th><th>峰值</th><th>节律度</th><th>分级</th></tr></thead><tbody>${rows}</tbody></table></div>
</div></body></html>`;
}

export class DaemonApi {
  async checkAvailable() {
    try {
      const resp = await fetch('/api/status', { cache: 'no-store' });
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  async getDevices() {
    const r = await fetch('/api/devices');
    return r.json();
  }

  async startMonitor(payload = {}) {
    const r = await fetch('/api/monitor/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return r.json();
  }

  async stopMonitor() {
    const r = await fetch('/api/monitor/stop', { method: 'POST', body: '{}' });
    return r.json();
  }

  async calibrate(durationSec = 5.0) {
    const r = await fetch('/api/monitor/calibrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration_sec: durationSec }),
    });
    return r.json();
  }

  async updateConfig(payload) {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return r.json();
  }

  async getReport(startTs, endTs) {
    const r = await fetch(`/api/report?start_ts=${encodeURIComponent(startTs)}&end_ts=${encodeURIComponent(endTs)}`);
    return r.json();
  }

  async getTrends(days = 14) {
    const r = await fetch(`/api/trends?days=${days}`);
    return r.json();
  }

  async syncBundle(bundle) {
    const r = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bundle, source: 'web' }),
    });
    return r.json();
  }

  async seedDemo(days = 7) {
    const r = await fetch('/api/demo/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days }),
    });
    return r.json();
  }
}
