/**
 * Mobile-First Browser Microphone & Synthetic Stream Monitor.
 * Optimized for iOS Safari & Android Chrome:
 * - Creates & resumes AudioContext synchronously inside user tap gesture (iOS requirement)
 * - Disables AGC & Noise Suppression for faithful snore acoustics
 * - Uses AudioWorklet with automatic ScriptProcessorNode fallback
 * - Manages Screen Wake Lock API + visibilitychange auto-recovery
 * - Zero raw audio persistence (RAM-only numeric DSP extraction)
 */

import { SnoreDetector, generateSyntheticAudio } from './dsp.js';

const WORKLET_CODE = `
class SnorePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._pos = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      const ch = input[0];
      let offset = 0;
      while (offset < ch.length) {
        const space = this._buf.length - this._pos;
        const copyLen = Math.min(space, ch.length - offset);
        this._buf.set(ch.subarray(offset, offset + copyLen), this._pos);
        this._pos += copyLen;
        offset += copyLen;
        if (this._pos >= this._buf.length) {
          this.port.postMessage(this._buf.slice(0));
          this._pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('snore-pcm-processor', SnorePcmProcessor);
`;

export class BrowserMonitor {
  constructor(localStore, callbacks = {}) {
    this.localStore = localStore;
    this.onTelemetry = callbacks.onTelemetry || (() => {});
    this.onEvent = callbacks.onEvent || (() => {});
    this.onStateChange = callbacks.onStateChange || (() => {});

    this.state = 'stopped'; // stopped | running | error
    this.simulateMode = false;
    this.deviceName = '未启动';
    this.error = null;
    this.wakeLockActive = false;
    this.sessionSnoreCount = 0;
    this.startedAt = null;
    this.sensitivity = 'medium';

    this.detector = new SnoreDetector({ sensitivity: this.sensitivity }, 16000);
    this._audioCtx = null;
    this._stream = null;
    this._node = null;
    this._wakeLock = null;
    this._simTimer = null;
    this._flushTimer = null;
    this._buckets = new Map();
    this._lastTelemetryAt = 0;

    this._onVisibility = () => {
      if (document.visibilityState === 'visible' && this.state === 'running') {
        this._acquireWakeLock();
        if (this._audioCtx && this._audioCtx.state === 'suspended') {
          this._audioCtx.resume().catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  getStatus() {
    return {
      state: this.state,
      simulate: this.simulateMode,
      device_name: this.deviceName,
      sample_rate: this.detector.sampleRate,
      started_at: this.startedAt,
      error: this.error,
      calibrating: this.detector.isCalibrating,
      sensitivity: this.sensitivity,
      noise_floor_db: Math.round(this.detector.noiseFloorDb * 10) / 10,
      session_snore_count: this.sessionSnoreCount,
      wake_lock: this.wakeLockActive,
    };
  }

  async listMicrophones() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return devs
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          id: d.deviceId,
          name: d.label || `手机麦克风 #${idx + 1}`,
          is_default: d.deviceId === 'default' || idx === 0,
        }));
    } catch {
      return [];
    }
  }

  setSensitivity(level) {
    this.sensitivity = level;
    this.detector.updateConfig({ sensitivity: level });
    this.onStateChange(this.getStatus());
  }

  calibrate(durationSec = 5.0) {
    this.detector.startCalibration(Date.now() / 1000, durationSec);
    this.onStateChange(this.getStatus());
  }

  async _acquireWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      this._wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLockActive = true;
      this._wakeLock.addEventListener('release', () => {
        this.wakeLockActive = false;
        this.onStateChange(this.getStatus());
      });
      this.onStateChange(this.getStatus());
    } catch {
      this.wakeLockActive = false;
    }
  }

  async _releaseWakeLock() {
    if (this._wakeLock) {
      try {
        await this._wakeLock.release();
      } catch {
        // ignore
      }
      this._wakeLock = null;
    }
    this.wakeLockActive = false;
  }

  async startMicrophone(deviceId = null) {
    // Synchronously unlock AudioContext inside user tap gesture for iOS Safari
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      this.state = 'error';
      this.error = '当前浏览器不支持 Web Audio API，请使用 Safari、Chrome 或 Edge 打开。';
      this.onStateChange(this.getStatus());
      return this.getStatus();
    }

    let preCtx = null;
    try {
      preCtx = new AudioCtx();
      if (preCtx.state === 'suspended') {
        preCtx.resume().catch(() => {});
      }
    } catch {
      preCtx = null;
    }

    await this.stop();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (preCtx) preCtx.close().catch(() => {});
      const isSecure = window.isSecureContext;
      this.state = 'error';
      this.error = isSecure
        ? '当前浏览器未开放麦克风接口，请检查系统隐私设置中的浏览器麦克风权限。'
        : '手机浏览器要求在 HTTPS 网址（或 localhost）下才能调用麦克风。请将 web/ 部署到任意 HTTPS 站点，或使用内置模拟声源体验。';
      this.onStateChange(this.getStatus());
      return this.getStatus();
    }

    try {
      const audioConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      };
      if (deviceId && deviceId !== 'default') {
        audioConstraints.deviceId = { exact: deviceId };
      }

      this._stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      const track = this._stream.getAudioTracks()[0];
      this.deviceName = track?.label || '手机默认麦克风';

      this._audioCtx = preCtx || new AudioCtx();
      if (this._audioCtx.state === 'suspended') {
        await this._audioCtx.resume();
      }

      const sr = this._audioCtx.sampleRate;
      this.detector = new SnoreDetector({ sensitivity: this.sensitivity }, sr);

      const source = this._audioCtx.createMediaStreamSource(this._stream);
      const silentGain = this._audioCtx.createGain();
      silentGain.gain.value = 0;

      let workletReady = false;
      if (this._audioCtx.audioWorklet && typeof Blob !== 'undefined') {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await this._audioCtx.audioWorklet.addModule(url);
          const worklet = new AudioWorkletNode(this._audioCtx, 'snore-pcm-processor');
          worklet.port.onmessage = (e) => {
            this._processChunk(e.data, Date.now() / 1000, 'web');
          };
          source.connect(worklet);
          worklet.connect(silentGain);
          silentGain.connect(this._audioCtx.destination);
          this._node = worklet;
          workletReady = true;
        } catch {
          workletReady = false;
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      if (!workletReady) {
        const sp = this._audioCtx.createScriptProcessor(2048, 1, 1);
        sp.onaudioprocess = (ev) => {
          const pcm = ev.inputBuffer.getChannelData(0);
          this._processChunk(pcm, Date.now() / 1000, 'web');
        };
        source.connect(sp);
        sp.connect(silentGain);
        silentGain.connect(this._audioCtx.destination);
        this._node = sp;
      }

      // Handle unexpected track end (e.g. phone call interruption)
      if (track) {
        track.onended = () => {
          if (this.state === 'running') {
            this.error = '麦克风被系统中断（如接听电话或锁屏），请点击重新开始监测。';
            this.stop();
          }
        };
      }

      this.simulateMode = false;
      this.state = 'running';
      this.error = null;
      this.startedAt = Date.now() / 1000;
      this.sessionSnoreCount = 0;
      this._startFlushLoop();
      await this._acquireWakeLock();
      this.onStateChange(this.getStatus());
      return this.getStatus();
    } catch (err) {
      if (preCtx && preCtx !== this._audioCtx) preCtx.close().catch(() => {});
      this.state = 'error';
      this.error = `麦克风启动失败：${err?.message || err}（请在手机浏览器弹窗中允许麦克风权限）`;
      await this._cleanupAudio();
      this.onStateChange(this.getStatus());
      return this.getStatus();
    }
  }

  async startSimulated(sceneKind = 'snore_moderate') {
    await this.stop();
    const sr = 16000;
    this.detector = new SnoreDetector({ sensitivity: this.sensitivity }, sr);
    this.simulateMode = true;
    this.state = 'running';
    this.error = null;
    this.startedAt = Date.now() / 1000;
    this.sessionSnoreCount = 0;

    const sceneNames = {
      snore_moderate: '模拟测试：中度周期鼾声',
      snore_severe: '模拟测试：重度周期鼾声',
      snore_mild: '模拟测试：轻度周期鼾声',
      fan: '模拟测试：空调/风扇稳态噪声',
      speech: '模拟测试：人声谈话（抗误报）',
      claps: '模拟测试：敲击/咳嗽脉冲（抗误报）',
    };
    this.deviceName = sceneNames[sceneKind] || '内置模拟测试声源';

    let audio = generateSyntheticAudio(sceneKind, 24.0, sr);
    let pos = 0;
    const chunkSec = 0.12;
    const chunkN = Math.floor(sr * chunkSec);

    this._startFlushLoop();
    this._simTimer = setInterval(() => {
      if (pos >= audio.length) {
        audio = generateSyntheticAudio(sceneKind, 24.0, sr);
        pos = 0;
      }
      const slice = audio.subarray(pos, Math.min(audio.length, pos + chunkN));
      pos += chunkN;
      this._processChunk(slice, Date.now() / 1000, 'sim');
    }, chunkSec * 1000);

    this.onStateChange(this.getStatus());
    return this.getStatus();
  }

  async stop() {
    if (this._simTimer) {
      clearInterval(this._simTimer);
      this._simTimer = null;
    }
    if (this._flushTimer) {
      clearInterval(this._flushTimer);
      this._flushTimer = null;
    }
    await this._cleanupAudio();
    await this._releaseWakeLock();

    const flushed = this.detector.flush(Date.now() / 1000);
    if (flushed.length) {
      this._recordEvents(flushed, this.simulateMode ? 'sim' : 'web');
    }
    await this._flushBuckets(true);

    this.state = 'stopped';
    this.startedAt = null;
    this.onStateChange(this.getStatus());
    return this.getStatus();
  }

  async _cleanupAudio() {
    if (this._node) {
      try {
        this._node.disconnect();
      } catch {
        // ignore
      }
      this._node = null;
    }
    if (this._stream) {
      for (const t of this._stream.getTracks()) t.stop();
      this._stream = null;
    }
    if (this._audioCtx) {
      try {
        await this._audioCtx.close();
      } catch {
        // ignore
      }
      this._audioCtx = null;
    }
  }

  _getBucket(ts, source) {
    const mts = Math.floor(ts / 60) * 60;
    let b = this._buckets.get(mts);
    if (!b) {
      b = {
        minute_ts: mts,
        monitoring_sec: 0,
        ambient_sum: 0,
        ambient_n: 0,
        peak_db: 0,
        snore_count: 0,
        snore_duration_sec: 0,
        max_severity: 0,
        conf_sum: 0,
        conf_n: 0,
        source,
      };
      this._buckets.set(mts, b);
    }
    return b;
  }

  _recordEvents(events, source) {
    const tagged = events.map((e) => ({ ...e, source }));
    this.localStore.addEvents(tagged).catch(() => {});
    for (const ev of tagged) {
      this.sessionSnoreCount++;
      const b = this._getBucket(ev.start_ts, source);
      b.snore_count++;
      b.snore_duration_sec += ev.duration_sec;
      b.peak_db = Math.max(b.peak_db, ev.peak_db);
      b.max_severity = Math.max(b.max_severity, ev.severity);
      b.conf_sum += ev.confidence;
      b.conf_n++;
      this.onEvent(ev);
    }
  }

  _processChunk(samples, endTs, source) {
    const { events, metrics } = this.detector.processSamples(samples, endTs);
    if (metrics) {
      const b = this._getBucket(metrics.timestamp, source);
      const chunkDur = samples.length / this.detector.sampleRate;
      b.monitoring_sec = Math.min(60, b.monitoring_sec + chunkDur);
      b.ambient_sum += metrics.noise_floor_db;
      b.ambient_n++;
      b.peak_db = Math.max(b.peak_db, metrics.rel_db);
    }
    if (events.length) {
      this._recordEvents(events, source);
    }

    const nowMs = performance.now();
    if (metrics && nowMs - this._lastTelemetryAt >= 120) {
      this._lastTelemetryAt = nowMs;
      this.onTelemetry({
        ...metrics,
        calibrating: this.detector.isCalibrating,
        session_snore_count: this.sessionSnoreCount,
        state: this.state,
      });
    }
  }

  _startFlushLoop() {
    if (this._flushTimer) clearInterval(this._flushTimer);
    this._flushTimer = setInterval(() => {
      this._flushBuckets(false).catch(() => {});
    }, 10000);
  }

  async _flushBuckets(force = false) {
    const curMin = Math.floor(Date.now() / 60000) * 60;
    for (const [mts, b] of Array.from(this._buckets.entries())) {
      const rec = {
        minute_ts: b.minute_ts,
        monitoring_sec: Math.round(Math.min(60, b.monitoring_sec) * 100) / 100,
        ambient_db: b.ambient_n ? Math.round((b.ambient_sum / b.ambient_n) * 10) / 10 : 0,
        peak_db: Math.round(b.peak_db * 10) / 10,
        snore_count: b.snore_count,
        snore_duration_sec: Math.round(b.snore_duration_sec * 100) / 100,
        max_severity: b.max_severity,
        avg_confidence: b.conf_n ? Math.round((b.conf_sum / b.conf_n) * 1000) / 1000 : 0,
        source: b.source,
      };
      await this.localStore.upsertMinute(rec);
      if (force || mts < curMin - 60) {
        this._buckets.delete(mts);
      }
    }
  }
}
