/**
 * SnoreGuard Web DSP Snore Detection Engine (Zero Audio Persistence)
 * Mathematical twin of snoreguard/dsp.py.
 * Works identically in browser (Web Audio API) and Node.js (for parity tests).
 */

export const SENSITIVITY_PRESETS = {
  low: {
    snr_threshold_db: 12.0,
    min_abs_db: 36.0,
    frame_score_threshold: 0.62,
    min_rhythm_bursts: 3,
  },
  medium: {
    snr_threshold_db: 9.0,
    min_abs_db: 32.0,
    frame_score_threshold: 0.54,
    min_rhythm_bursts: 2,
  },
  high: {
    snr_threshold_db: 6.5,
    min_abs_db: 28.0,
    frame_score_threshold: 0.46,
    min_rhythm_bursts: 2,
  },
};

export function createDefaultConfig(overrides = {}) {
  const base = {
    sample_rate: 16000,
    sensitivity: 'medium',
    snr_threshold_db: 9.0,
    min_abs_db: 32.0,
    frame_score_threshold: 0.54,
    snore_low_hz: 50.0,
    snore_core_high_hz: 500.0,
    snore_mid_high_hz: 1200.0,
    analysis_max_hz: 4000.0,
    min_burst_sec: 0.32,
    max_burst_sec: 4.2,
    burst_gap_tolerance_sec: 0.3,
    min_rhythm_interval_sec: 1.8,
    max_rhythm_interval_sec: 9.5,
    rhythm_window_sec: 45.0,
    min_rhythm_bursts: 2,
    solo_strong_confidence: 0.86,
    initial_noise_floor_db: 30.0,
    noise_floor_min_db: 15.0,
    noise_floor_max_db: 75.0,
    moderate_snr_db: 16.0,
    severe_snr_db: 25.0,
    episode_gap_sec: 60.0,
  };
  if (overrides.sensitivity && SENSITIVITY_PRESETS[overrides.sensitivity]) {
    Object.assign(base, SENSITIVITY_PRESETS[overrides.sensitivity]);
  }
  return Object.assign(base, overrides);
}

function clamp(val, lo, hi) {
  return val < lo ? lo : val > hi ? hi : val;
}

function ramp(val, x0, x1) {
  if (x1 === x0) return val >= x0 ? 1.0 : 0.0;
  return clamp((val - x0) / (x1 - x0), 0.0, 1.0);
}

function trapezoid(val, loZero, loOne, hiOne, hiZero) {
  if (val <= loZero || val >= hiZero) return 0.0;
  if (val >= loOne && val <= hiOne) return 1.0;
  if (val < loOne) return ramp(val, loZero, loOne);
  return ramp(val, hiZero, hiOne);
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function chooseFftSizes(sampleRate) {
  if (sampleRate <= 24000) return [1024, 512];
  if (sampleRate <= 48000) return [2048, 1024];
  return [4096, 2048];
}

/**
 * In-place iterative Cooley-Tukey Radix-2 FFT.
 * Computes power spectrum |FFT(realInput)|^2 for bins 0..N/2.
 */
class RealPowerFFT {
  constructor(size) {
    this.size = size;
    this.half = (size >> 1) + 1;
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.power = new Float64Array(this.half);

    // Precompute bit-reversal table and twiddle factors
    this.rev = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>= 1;
      }
      this.rev[i] = y;
    }

    this.cosTable = new Float64Array(size >> 1);
    this.sinTable = new Float64Array(size >> 1);
    for (let i = 0; i < (size >> 1); i++) {
      const angle = (-2.0 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  computePower(input) {
    const n = this.size;
    const re = this.re;
    const im = this.im;
    const rev = this.rev;

    for (let i = 0; i < n; i++) {
      re[rev[i]] = input[i];
      im[rev[i]] = 0.0;
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let twIdx = 0;
        for (let j = 0; j < halfLen; j++) {
          const wr = this.cosTable[twIdx];
          const wi = this.sinTable[twIdx];
          twIdx += step;

          const uIdx = i + j;
          const vIdx = uIdx + halfLen;
          const vr = re[vIdx] * wr - im[vIdx] * wi;
          const vi = re[vIdx] * wi + im[vIdx] * wr;

          re[vIdx] = re[uIdx] - vr;
          im[vIdx] = im[uIdx] - vi;
          re[uIdx] += vr;
          im[uIdx] += vi;
        }
      }
    }

    const power = this.power;
    for (let k = 0; k < this.half; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }
    return power;
  }
}

export class SnoreDetector {
  constructor(config = {}, sampleRate = null) {
    this.config = createDefaultConfig(config);
    this.sampleRate = Math.round(sampleRate || this.config.sample_rate);
    const [frameSize, hopSize] = chooseFftSizes(this.sampleRate);
    this.frameSize = frameSize;
    this.hopSize = hopSize;
    this.frameDt = this.hopSize / this.sampleRate;

    this._fft = new RealPowerFFT(this.frameSize);
    this._window = new Float64Array(this.frameSize);
    for (let i = 0; i < this.frameSize; i++) {
      this._window[i] = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / (this.frameSize - 1)));
    }
    this._workFrame = new Float64Array(this.frameSize);

    const nBins = (this.frameSize >> 1) + 1;
    this._freqs = new Float64Array(nBins);
    for (let k = 0; k < nBins; k++) {
      this._freqs[k] = (k * this.sampleRate) / this.frameSize;
    }

    this._buildBandIndices();

    // Precompute 32 display spectrum bins (0..2000 Hz)
    this._visBins = [];
    const maxVisHz = 2000.0;
    const nVis = 32;
    for (let i = 0; i < nVis; i++) {
      const f0 = (i / nVis) * maxVisHz;
      const f1 = ((i + 1) / nVis) * maxVisHz;
      let start = -1;
      let end = -1;
      for (let k = 0; k < nBins; k++) {
        if (this._freqs[k] >= f0 && this._freqs[k] < f1) {
          if (start === -1) start = k;
          end = k + 1;
        }
      }
      if (start === -1) {
        const target = 0.5 * (f0 + f1);
        let best = 0;
        let bestDist = Infinity;
        for (let k = 0; k < nBins; k++) {
          const d = Math.abs(this._freqs[k] - target);
          if (d < bestDist) {
            bestDist = d;
            best = k;
          }
        }
        this._visBins.push([best, best + 1]);
      } else {
        this._visBins.push([start, end]);
      }
    }

    this.reset();
  }

  _buildBandIndices() {
    const cfg = this.config;
    const nBins = this._freqs.length;
    this._idxCore = [];
    this._idxMid = [];
    this._idxHigh = [];
    this._idxTotal = [];
    this._idxFlat = [];
    for (let k = 0; k < nBins; k++) {
      const f = this._freqs[k];
      if (f >= cfg.snore_low_hz && f < cfg.snore_core_high_hz) this._idxCore.push(k);
      if (f >= cfg.snore_core_high_hz && f < cfg.snore_mid_high_hz) this._idxMid.push(k);
      if (f >= cfg.snore_mid_high_hz && f <= cfg.analysis_max_hz) this._idxHigh.push(k);
      if (f >= cfg.snore_low_hz && f <= cfg.analysis_max_hz) this._idxTotal.push(k);
      if (f >= cfg.snore_low_hz && f <= 2000.0) this._idxFlat.push(k);
    }
  }

  updateConfig(partial) {
    if (partial.sensitivity && SENSITIVITY_PRESETS[partial.sensitivity]) {
      Object.assign(this.config, SENSITIVITY_PRESETS[partial.sensitivity]);
    }
    Object.assign(this.config, partial);
    this._buildBandIndices();
  }

  reset() {
    this._pcmBuf = new Float64Array(0);
    this.noiseFloorDb = this.config.initial_noise_floor_db;
    this._bootstrapFrames = [];
    this._bootstrapped = false;

    this._calibrating = false;
    this._calEndTs = 0;
    this._calSamples = [];

    this._recentDbsMax = Math.max(16, Math.round(3.5 / this.frameDt));
    this._recentDbs = [];
    this._steadyDurationSec = 0;

    this._preTriggerCount = 0;
    this._inBurst = false;
    this._burstStartTs = 0;
    this._burstLastActiveTs = 0;
    this._burstScores = [];
    this._burstDbs = [];
    this._burstSnrs = [];
    this._burstCentroids = [];
    this._burstLowRatios = [];
    this._burstFloorDb = this.noiseFloorDb;
    this._suppressUntilQuiet = false;

    this._candidates = [];
    this.lastMetrics = null;
  }

  startCalibration(nowTs, durationSec = 5.0) {
    this._calibrating = true;
    this._calEndTs = nowTs + durationSec;
    this._calSamples = [];
  }

  get isCalibrating() {
    return this._calibrating;
  }

  processSamples(samples, endTimestamp) {
    const len = samples.length;
    if (!len) return { events: [], metrics: this.lastMetrics };

    const prevLen = this._pcmBuf.length;
    const buf = new Float64Array(prevLen + len);
    if (prevLen) buf.set(this._pcmBuf, 0);
    buf.set(samples, prevLen);

    const chunkStartTs = endTimestamp - len / this.sampleRate;
    const bufStartTs = chunkStartTs - prevLen / this.sampleRate;

    const events = [];
    let offset = 0;
    let latest = this.lastMetrics;

    while (offset + this.frameSize <= buf.length) {
      const frame = buf.subarray(offset, offset + this.frameSize);
      const frameTs = bufStartTs + (offset + this.frameSize) / this.sampleRate;
      const res = this._processFrame(frame, frameTs);
      if (res.events.length) events.push(...res.events);
      latest = res.metrics;
      offset += this.hopSize;
    }

    this._pcmBuf = buf.slice(offset);
    this.lastMetrics = latest;
    return { events, metrics: latest };
  }

  flush(timestamp) {
    if (this._inBurst) return this._finalizeBurst(timestamp);
    return [];
  }

  _processFrame(frame, ts) {
    const cfg = this.config;
    const n = this.frameSize;

    // Remove DC offset and compute RMS + ZCR
    let mean = 0;
    for (let i = 0; i < n; i++) mean += frame[i];
    mean /= n;

    let sumSq = 0;
    let crossings = 0;
    let prevPos = frame[0] - mean >= 0;
    for (let i = 0; i < n; i++) {
      const v = frame[i] - mean;
      sumSq += v * v;
      this._workFrame[i] = v * this._window[i];
      if (i > 0) {
        const curPos = v >= 0;
        if (curPos !== prevPos) crossings++;
        prevPos = curPos;
      }
    }

    const rms = Math.sqrt(sumSq / n);
    const dbfs = 20.0 * Math.log10(Math.max(rms, 1e-7));
    const relDb = clamp(dbfs + 90.0, 0.0, 100.0);
    const zcrHz = crossings * (this.sampleRate / (n - 1));

    // Calibration handling
    if (this._calibrating) {
      this._calSamples.push(relDb);
      if (ts >= this._calEndTs && this._calSamples.length) {
        this.noiseFloorDb = clamp(
          percentile(this._calSamples, 70),
          cfg.noise_floor_min_db,
          cfg.noise_floor_max_db
        );
        this._calibrating = false;
        this._bootstrapped = true;
        this._steadyDurationSec = 0;
        this._recentDbs = [];
      }
    }

    // Fast startup bootstrap
    if (!this._bootstrapped) {
      this._bootstrapFrames.push(relDb);
      const targetFrames = Math.max(8, Math.round(1.2 / this.frameDt));
      if (this._bootstrapFrames.length >= targetFrames) {
        this.noiseFloorDb = clamp(
          percentile(this._bootstrapFrames, 25),
          cfg.noise_floor_min_db,
          cfg.noise_floor_max_db
        );
        this._bootstrapped = true;
        this._bootstrapFrames = [];
      } else {
        let minDb = this._bootstrapFrames[0];
        for (let i = 1; i < this._bootstrapFrames.length; i++) {
          if (this._bootstrapFrames[i] < minDb) minDb = this._bootstrapFrames[i];
        }
        this.noiseFloorDb = clamp(minDb, cfg.noise_floor_min_db, cfg.noise_floor_max_db);
      }
    }

    // Steady noise detector
    this._recentDbs.push(relDb);
    if (this._recentDbs.length > this._recentDbsMax) {
      this._recentDbs.shift();
    }
    if (this._recentDbs.length >= 16) {
      let m = 0;
      for (let i = 0; i < this._recentDbs.length; i++) m += this._recentDbs[i];
      m /= this._recentDbs.length;
      let v = 0;
      for (let i = 0; i < this._recentDbs.length; i++) {
        const d = this._recentDbs[i] - m;
        v += d * d;
      }
      const dbStd = Math.sqrt(v / this._recentDbs.length);
      if (dbStd < 2.4 && relDb > this.noiseFloorDb + 3.0) {
        this._steadyDurationSec += this.frameDt;
      } else {
        this._steadyDurationSec = Math.max(0.0, this._steadyDurationSec - 2.0 * this.frameDt);
      }
    }
    const steadyNoise = this._steadyDurationSec >= 4.0;

    // FFT power spectrum
    const power = this._fft.computePower(this._workFrame);

    let eCore = 0;
    for (let i = 0; i < this._idxCore.length; i++) eCore += power[this._idxCore[i]];
    let eMid = 0;
    for (let i = 0; i < this._idxMid.length; i++) eMid += power[this._idxMid[i]];
    let eHigh = 0;
    for (let i = 0; i < this._idxHigh.length; i++) eHigh += power[this._idxHigh[i]];
    const eTotal = eCore + eMid + eHigh + 1e-12;

    const lowRatio = eCore / eTotal;
    const snoreBandRatio = (eCore + 0.45 * eMid) / eTotal;
    const highRatio = eHigh / eTotal;

    let weightedFreq = 0;
    for (let i = 0; i < this._idxTotal.length; i++) {
      const k = this._idxTotal[i];
      weightedFreq += this._freqs[k] * power[k];
    }
    const centroidHz = weightedFreq / eTotal;

    let flatSum = 0;
    let flatLogSum = 0;
    let flatMax = 0;
    for (let i = 0; i < this._idxFlat.length; i++) {
      const p = power[this._idxFlat[i]];
      flatSum += p;
      flatLogSum += Math.log(p + 1e-12);
      if (p > flatMax) flatMax = p;
    }
    const flatSumSafe = flatSum + 1e-12;
    const meanArith = flatSumSafe / this._idxFlat.length;
    const meanGeom = Math.exp(flatLogSum / this._idxFlat.length);
    const flatness = clamp(meanGeom / (meanArith + 1e-12), 0.0, 1.0);
    const toneDominance = flatMax / flatSumSafe;

    // 32-bin visual spectrum
    const visBins = new Array(this._visBins.length);
    const refScale = Math.max(flatMax, 1e-6);
    const logRef = Math.log10(refScale * 1e-4 + 1e-9);
    const ampScale = clamp((relDb - 15.0) / 55.0, 0.05, 1.0);
    for (let i = 0; i < this._visBins.length; i++) {
      const [i0, i1] = this._visBins[i];
      let s = 0;
      for (let k = i0; k < i1; k++) s += power[k];
      const val = s / (i1 - i0);
      const norm = clamp((Math.log10(val + 1e-9) - logRef) / 4.0, 0.0, 1.0);
      visBins[i] = norm * ampScale;
    }

    const snrDb = relDb - this.noiseFloorDb;

    let frameScore = 0.0;
    if (!(relDb < cfg.min_abs_db || snrDb < cfg.snr_threshold_db * 0.65 || this._calibrating)) {
      const sSnr = ramp(snrDb, cfg.snr_threshold_db * 0.65, cfg.snr_threshold_db + 11.0);
      const sLow = Math.max(
        ramp(lowRatio, 0.24, 0.66),
        0.85 * ramp(snoreBandRatio, 0.45, 0.85)
      );
      const sHighOk = ramp(highRatio, 0.44, 0.16);
      const sCentroid = trapezoid(centroidHz, 65.0, 115.0, 620.0, 1180.0);
      const sZcr = trapezoid(zcrHz, 70.0, 130.0, 1300.0, 2500.0);
      const sFlat = ramp(flatness, 0.62, 0.28);
      const sToneOk = ramp(toneDominance, 0.72, 0.42);

      const spectralScore =
        (0.34 * sLow + 0.24 * sCentroid + 0.16 * sZcr + 0.14 * sFlat + 0.12 * sHighOk) *
        sToneOk *
        (0.3 + 0.7 * sHighOk);

      frameScore = clamp(spectralScore * (0.45 + 0.55 * sSnr), 0.0, 1.0);
      if (steadyNoise) frameScore *= 0.35;
    }

    // Update adaptive ambient noise floor
    if (!this._calibrating && this._bootstrapped) {
      if (relDb < this.noiseFloorDb) {
        const alpha = 1.0 - Math.exp(-this.frameDt / 1.5);
        this.noiseFloorDb += alpha * (relDb - this.noiseFloorDb);
      } else if (steadyNoise || this._suppressUntilQuiet) {
        const alpha = 1.0 - Math.exp(-this.frameDt / 3.5);
        this.noiseFloorDb += alpha * (relDb - this.noiseFloorDb);
      } else if (!this._inBurst && frameScore < 0.35) {
        const alpha = 1.0 - Math.exp(-this.frameDt / 90.0);
        this.noiseFloorDb += alpha * (relDb - this.noiseFloorDb);
      }
      this.noiseFloorDb = clamp(
        this.noiseFloorDb,
        cfg.noise_floor_min_db,
        cfg.noise_floor_max_db
      );
    }

    // Burst segmentation state machine
    let events = [];
    const activeOn =
      frameScore >= cfg.frame_score_threshold &&
      snrDb >= cfg.snr_threshold_db &&
      !steadyNoise;
    const activeHold =
      frameScore >= cfg.frame_score_threshold * 0.72 &&
      snrDb >= cfg.snr_threshold_db * 0.65;

    if (this._suppressUntilQuiet) {
      if (snrDb < cfg.snr_threshold_db * 0.5 || relDb < cfg.min_abs_db) {
        this._suppressUntilQuiet = false;
      }
    } else if (!this._inBurst) {
      if (activeOn) {
        this._preTriggerCount++;
        if (this._preTriggerCount >= 2) {
          this._inBurst = true;
          this._burstStartTs = ts - this.frameDt;
          this._burstLastActiveTs = ts;
          this._burstScores = [frameScore];
          this._burstDbs = [relDb];
          this._burstSnrs = [snrDb];
          this._burstCentroids = [centroidHz];
          this._burstLowRatios = [lowRatio];
          this._burstFloorDb = this.noiseFloorDb;
        }
      } else {
        this._preTriggerCount = 0;
      }
    } else {
      if (activeHold) {
        this._burstLastActiveTs = ts;
        this._burstScores.push(frameScore);
        this._burstDbs.push(relDb);
        this._burstSnrs.push(snrDb);
        this._burstCentroids.push(centroidHz);
        this._burstLowRatios.push(lowRatio);

        if (ts - this._burstStartTs > cfg.max_burst_sec) {
          this._clearBurst();
          this._suppressUntilQuiet = true;
        }
      } else {
        const gap = ts - this._burstLastActiveTs;
        if (gap >= cfg.burst_gap_tolerance_sec) {
          events = this._finalizeBurst(this._burstLastActiveTs);
        }
      }
    }

    const metrics = {
      timestamp: Math.round(ts * 1000) / 1000,
      rel_db: Math.round(relDb * 10) / 10,
      noise_floor_db: Math.round(this.noiseFloorDb * 10) / 10,
      snr_db: Math.round(snrDb * 10) / 10,
      low_ratio: Math.round(lowRatio * 1000) / 1000,
      high_ratio: Math.round(highRatio * 1000) / 1000,
      centroid_hz: Math.round(centroidHz * 10) / 10,
      zcr_hz: Math.round(zcrHz * 10) / 10,
      flatness: Math.round(flatness * 1000) / 1000,
      tone_dominance: Math.round(toneDominance * 1000) / 1000,
      frame_score: Math.round(frameScore * 1000) / 1000,
      in_burst: this._inBurst,
      steady_noise: steadyNoise || this._suppressUntilQuiet,
      spectrum: visBins,
    };
    return { events, metrics };
  }

  _clearBurst() {
    this._inBurst = false;
    this._preTriggerCount = 0;
    this._burstScores = [];
    this._burstDbs = [];
    this._burstSnrs = [];
    this._burstCentroids = [];
    this._burstLowRatios = [];
  }

  _finalizeBurst(endTs) {
    const cfg = this.config;
    const duration = Math.max(0.0, endTs - this._burstStartTs);
    const scores = this._burstScores.slice();
    const dbs = this._burstDbs.slice();
    const snrs = this._burstSnrs.slice();
    const centroids = this._burstCentroids.slice();
    const lowRatios = this._burstLowRatios.slice();
    const startTs = this._burstStartTs;
    const floorDb = this._burstFloorDb;
    this._clearBurst();

    if (!scores.length || duration < cfg.min_burst_sec || duration > cfg.max_burst_sec) {
      return [];
    }

    scores.sort((a, b) => b - a);
    const topN = Math.max(1, Math.floor(scores.length / 2));
    let topSum = 0;
    for (let i = 0; i < topN; i++) topSum += scores[i];
    const acousticConf = topSum / topN;

    const peakDb = Math.max(...dbs);
    const peakSnrDb = Math.max(...snrs);
    const avgCentroid = centroids.reduce((a, b) => a + b, 0) / centroids.length;
    const avgLowRatio = lowRatios.reduce((a, b) => a + b, 0) / lowRatios.length;

    const cand = {
      start_ts: startTs,
      end_ts: endTs,
      duration_sec: duration,
      peak_db: peakDb,
      peak_snr_db: peakSnrDb,
      noise_floor_db: floorDb,
      acoustic_conf: acousticConf,
      avg_centroid_hz: avgCentroid,
      avg_low_ratio: avgLowRatio,
      confirmed: false,
    };

    const cutoff = startTs - cfg.rhythm_window_sec;
    while (this._candidates.length && this._candidates[0].start_ts < cutoff) {
      this._candidates.shift();
    }
    this._candidates.push(cand);

    return this._evaluateRhythm();
  }

  _classifySeverity(peakSnrDb, peakDb) {
    const cfg = this.config;
    if (peakSnrDb >= cfg.severe_snr_db || peakDb >= 68.0) return 3;
    if (peakSnrDb >= cfg.moderate_snr_db || peakDb >= 56.0) return 2;
    return 1;
  }

  _makeEvent(cand, rhythmScore) {
    const combinedConf = clamp(0.65 * cand.acoustic_conf + 0.35 * rhythmScore, 0.0, 1.0);
    const severity = this._classifySeverity(cand.peak_snr_db, cand.peak_db);
    return {
      start_ts: Math.round(cand.start_ts * 1000) / 1000,
      end_ts: Math.round(cand.end_ts * 1000) / 1000,
      duration_sec: Math.round(cand.duration_sec * 100) / 100,
      peak_db: Math.round(cand.peak_db * 10) / 10,
      peak_snr_db: Math.round(cand.peak_snr_db * 10) / 10,
      noise_floor_db: Math.round(cand.noise_floor_db * 10) / 10,
      confidence: Math.round(combinedConf * 1000) / 1000,
      rhythm_score: Math.round(rhythmScore * 1000) / 1000,
      severity,
      avg_centroid_hz: Math.round(cand.avg_centroid_hz * 10) / 10,
      avg_low_ratio: Math.round(cand.avg_low_ratio * 1000) / 1000,
    };
  }

  _evaluateRhythm() {
    const cfg = this.config;
    const cands = this._candidates;
    if (!cands.length) return [];

    const chain = [cands[cands.length - 1]];
    const intervals = [];
    for (let i = cands.length - 2; i >= 0; i--) {
      const prev = cands[i];
      const dt = chain[chain.length - 1].start_ts - prev.start_ts;
      if (dt >= cfg.min_rhythm_interval_sec && dt <= cfg.max_rhythm_interval_sec) {
        chain.push(prev);
        intervals.push(dt);
      } else if (dt > cfg.max_rhythm_interval_sec) {
        break;
      }
    }
    chain.reverse();

    const emitted = [];
    if (chain.length >= cfg.min_rhythm_bursts) {
      let regularity = 0.72;
      if (intervals.length >= 2) {
        const meanDt = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        const varDt =
          intervals.reduce((a, d) => a + (d - meanDt) ** 2, 0) / intervals.length;
        const cv = Math.sqrt(varDt) / Math.max(meanDt, 1e-6);
        regularity = clamp(1.0 - cv / 0.55, 0.0, 1.0);
      }
      const rhythmScore = clamp(
        0.62 + 0.1 * Math.min(chain.length - 1, 3) + 0.18 * regularity,
        0.0,
        1.0
      );
      for (const c of chain) {
        if (!c.confirmed) {
          c.confirmed = true;
          emitted.push(this._makeEvent(c, rhythmScore));
        }
      }
    } else {
      const newest = cands[cands.length - 1];
      if (
        !newest.confirmed &&
        newest.acoustic_conf >= cfg.solo_strong_confidence &&
        newest.peak_snr_db >= cfg.snr_threshold_db + 8.0 &&
        newest.duration_sec >= 0.55
      ) {
        newest.confirmed = true;
        emitted.push(this._makeEvent(newest, 0.3));
      }
    }
    return emitted;
  }
}

/**
 * Generates realistic synthetic audio signals for self-testing and live demos
 * without needing any audio files.
 */
export function generateSyntheticAudio(kind, durationSec, sampleRate = 16000) {
  const n = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(n);
  // Deterministic PRNG (LCG) for reproducible testing
  let seed = 1337;
  const randn = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, seed / 4294967296);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u2 = seed / 4294967296;
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  };

  // Quiet bedroom noise floor (~28-30 dB rel => rms ~ 0.0009)
  for (let i = 0; i < n; i++) {
    out[i] = randn() * 0.0009;
  }

  if (kind === 'silence') return out;

  if (kind === 'fan') {
    // Steady broadband + low hum air conditioner/fan (~48 dB rel)
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const w = randn() * 0.012;
      lp = 0.85 * lp + 0.15 * w;
      out[i] += lp + 0.004 * Math.sin(2 * Math.PI * 100 * t) + w * 0.45;
    }
    return out;
  }

  if (kind === 'hum') {
    // Pure 60Hz mains hum
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      out[i] += 0.05 * Math.sin(2 * Math.PI * 60 * t);
    }
    return out;
  }

  if (kind === 'speech') {
    // High-centroid modulated syllables (1.2kHz - 3.2kHz dominant)
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const syl = Math.max(0, Math.sin(2 * Math.PI * 3.8 * t));
      const carrier =
        0.35 * Math.sin(2 * Math.PI * 1450 * t) +
        0.4 * Math.sin(2 * Math.PI * 2250 * t) +
        0.25 * Math.sin(2 * Math.PI * 3100 * t) +
        0.2 * randn();
      out[i] += 0.035 * syl * carrier;
    }
    return out;
  }

  if (kind === 'claps') {
    // Short impulsive knocks (80ms) every 3s
    for (let beat = 2.0; beat < durationSec - 0.5; beat += 3.0) {
      const start = Math.floor(beat * sampleRate);
      const len = Math.floor(0.08 * sampleRate);
      for (let j = 0; j < len && start + j < n; j++) {
        const env = Math.exp(-j / (0.02 * sampleRate));
        out[start + j] += 0.18 * env * randn();
      }
    }
    return out;
  }

  // Realistic palatal snoring: periodic 1.0-1.4s bursts every ~4.0s
  // Fundamental ~110-145 Hz + rich harmonics up to ~480 Hz + palatal flutter (22 Hz)
  const ampMap = { snore_mild: 0.012, snore_moderate: 0.035, snore_severe: 0.11 };
  const amp = ampMap[kind] || 0.04;
  const period = 4.0;
  for (let onset = 2.2; onset + 1.3 < durationSec; onset += period) {
    const dur = 1.15;
    const start = Math.floor(onset * sampleRate);
    const len = Math.floor(dur * sampleRate);
    const f0 = 115 + 15 * Math.sin(onset);
    for (let j = 0; j < len && start + j < n; j++) {
      const u = j / len;
      const t = j / sampleRate;
      const env = Math.sin(Math.PI * u) ** 0.7 * (0.78 + 0.22 * Math.sin(2 * Math.PI * 24 * t));
      const harm =
        0.48 * Math.sin(2 * Math.PI * f0 * t) +
        0.3 * Math.sin(2 * Math.PI * 2 * f0 * t + 0.4) +
        0.16 * Math.sin(2 * Math.PI * 3 * f0 * t + 0.9) +
        0.08 * Math.sin(2 * Math.PI * 4 * f0 * t) +
        0.05 * randn();
      out[start + j] += amp * env * harm;
    }
  }
  return out;
}
