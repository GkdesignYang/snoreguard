/**
 * SnoreGuard Mobile Web App (PWA) Controller
 * Defaults to standalone phone browser mode (Web Audio API + IndexedDB, zero server needed),
 * while seamlessly supporting optional connection/sync to a local Python 24/7 daemon.
 */

import { BrowserMonitor } from './audio.js';
import {
  HourlyChart,
  TimelineHeatmapChart,
  TrendsChart,
  drawLiveSpectrum,
  drawLiveWaveform,
} from './charts.js';
import {
  DaemonApi,
  LocalStore,
  fmtDurationCn,
  fmtTimeHM,
  fmtTimeHMS,
  getWindowBounds,
  reportToCsv,
  reportToStandaloneHtml,
  todayDateStr,
} from './store.js';

const $ = (id) => document.getElementById(id);

function fmtElapsed(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

class SnoreGuardMobileApp {
  constructor() {
    this.localStore = new LocalStore();
    this.daemonApi = new DaemonApi();
    this.daemonAvailable = false;
    // Default to standalone mobile PWA mode so phones work directly out of the box
    this.mode = 'browser'; // 'browser' | 'daemon'
    this.activeTab = 'monitor';
    this.windowMode = 'night'; // 'night' (21:00-11:00) | 'day' (00:00-24:00)
    this.selectedDate = todayDateStr();
    this.currentReport = null;
    this.currentTrends = [];
    this.waveHistory = [];
    this.sse = null;
    this.daemonStatus = null;
    this.deferredInstallPrompt = null;
    this.elapsedTimer = null;
    this.refreshTimer = null;
    this.nightClockTimer = null;

    this.browserMonitor = new BrowserMonitor(this.localStore, {
      onTelemetry: (m) => this._onTelemetry(m, 'browser'),
      onEvent: (ev) => this._onSnoreEvent(ev, 'browser'),
      onStateChange: (st) => this._renderMonitorState(st, 'browser'),
    });

    this.timelineChart = new TimelineHeatmapChart($('canvasTimeline'), $('tipTimeline'));
    this.hourlyChart = new HourlyChart($('canvasHourly'), $('tipHourly'));
    this.trendsChart = new TrendsChart($('canvasTrends'), (dateStr) => {
      this.selectedDate = dateStr;
      $('datePicker').value = dateStr;
      this.switchTab('records');
      this.loadReportAndTrends();
    });
  }

  async init() {
    $('datePicker').value = this.selectedDate;
    this._bindUI();
    this._registerServiceWorker();
    this._setupPwaInstallPrompt();

    // Probe optional local Python backend only on localhost (avoids 404 noise on GitHub Pages)
    const isLocalHost =
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      location.hostname === '::1';
    const statusResp = isLocalHost ? await this.daemonApi.checkAvailable() : null;
    if (statusResp && statusResp.ok) {
      this.daemonAvailable = true;
      this.daemonStatus = statusResp.monitor;
      $('syncRow').style.display = 'flex';
      this._connectSSE();
    } else {
      this.daemonAvailable = false;
      $('btnModeDaemon').title = '当前为独立手机网页版，未连接电脑后台';
    }

    this._syncModeButtons();
    await this._populateDevices();
    this._renderMonitorState(this.browserMonitor.getStatus(), 'browser');

    drawLiveSpectrum($('canvasSpectrum'), null);
    drawLiveWaveform($('canvasWave'), []);

    await this.loadReportAndTrends();

    // Update elapsed monitoring clock every second
    this.elapsedTimer = setInterval(() => this._tickElapsedClock(), 1000);

    // Refresh active records periodically while monitoring
    this.refreshTimer = setInterval(() => {
      const running =
        this.mode === 'daemon'
          ? this.daemonStatus?.state === 'running'
          : this.browserMonitor.state === 'running';
      if (running) this.loadReportAndTrends(true);
    }, 15000);

    window.addEventListener('resize', () => this._redrawVisibleCharts());
  }

  _registerServiceWorker() {
    if (
      'serviceWorker' in navigator &&
      (location.protocol === 'https:' ||
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1')
    ) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  _setupPwaInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      $('btnInstallPwa').style.display = 'inline-flex';
      $('installHint').textContent = '你的手机浏览器支持一键安装为桌面独立 App，离线也可随时打开监测。';
    });

    $('btnInstallPwa').addEventListener('click', async () => {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      const choice = await this.deferredInstallPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        $('btnInstallPwa').style.display = 'none';
        this._showBanner('已添加到手机主屏幕，下次可直接从桌面图标打开！', 'info');
      }
      this.deferredInstallPrompt = null;
    });
  }

  switchTab(tabName) {
    this.activeTab = tabName;
    for (const page of document.querySelectorAll('.tab-page')) {
      page.classList.toggle('active', page.id === `tab-${tabName}`);
    }
    for (const btn of $('bottomNav').querySelectorAll('.nav-item')) {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    }
    // Redraw canvases now that container has real layout width
    requestAnimationFrame(() => this._redrawVisibleCharts());
  }

  _redrawVisibleCharts() {
    if (this.activeTab === 'monitor') {
      drawLiveSpectrum($('canvasSpectrum'), this.waveHistory[this.waveHistory.length - 1] || null);
      drawLiveWaveform($('canvasWave'), this.waveHistory);
    } else if (this.activeTab === 'records' && this.currentReport) {
      this.timelineChart.render(this.currentReport);
      this.hourlyChart.render(this.currentReport.hourly);
    } else if (this.activeTab === 'trends' && this.currentTrends.length) {
      this.trendsChart.render(this.currentTrends, this.selectedDate);
    }
  }

  _showBanner(text, type = 'info') {
    const el = $('banner');
    $('bannerText').textContent = text;
    el.className = `banner show ${type}`;
  }

  _hideBanner() {
    $('banner').className = 'banner';
  }

  _bindUI() {
    $('btnBannerClose').addEventListener('click', () => this._hideBanner());

    // Bottom Navigation
    $('bottomNav').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      this.switchTab(btn.dataset.tab);
      if (btn.dataset.tab === 'records' || btn.dataset.tab === 'trends') {
        this.loadReportAndTrends(true);
      }
    });

    // Mode Switch in Settings (Browser PWA vs Optional Daemon)
    $('modeSwitch').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn) return;
      const targetMode = btn.dataset.mode;
      if (targetMode === 'daemon' && !this.daemonAvailable) {
        this._showBanner(
          '当前为独立手机网页版，未检测到局域网 Python 后台服务。你可以直接在手机端离线完成全部监测与图表查看！',
          'info'
        );
        return;
      }
      this.mode = targetMode;
      this.waveHistory = [];
      this._syncModeButtons();
      await this._populateDevices();
      if (this.mode === 'daemon') {
        const res = await this.daemonApi.checkAvailable();
        if (res?.monitor) {
          this.daemonStatus = res.monitor;
          this._renderMonitorState(res.monitor, 'daemon');
        }
      } else {
        this._renderMonitorState(this.browserMonitor.getStatus(), 'browser');
      }
      await this.loadReportAndTrends();
    });

    // Big Orb Start / Stop
    $('btnToggleMonitor').addEventListener('click', async () => {
      this._hideBanner();
      if (this.mode === 'daemon') {
        const isRunning = ['running', 'starting', 'reconnecting'].includes(this.daemonStatus?.state);
        if (isRunning) {
          const res = await this.daemonApi.stopMonitor();
          this.daemonStatus = res.monitor;
          this._renderMonitorState(res.monitor, 'daemon');
          await this.loadReportAndTrends(true);
        } else {
          const devVal = $('deviceSelect').value;
          const payload = devVal !== '' && devVal !== 'default' ? { device: Number(devVal), simulate: false } : { simulate: false };
          const res = await this.daemonApi.startMonitor(payload);
          this.daemonStatus = res.monitor;
          this._renderMonitorState(res.monitor, 'daemon');
          if (!res.ok && res.monitor?.error) this._showBanner(res.monitor.error, 'error');
        }
      } else {
        if (this.browserMonitor.state === 'running') {
          await this.browserMonitor.stop();
          await this.loadReportAndTrends(true);
        } else {
          const devId = $('deviceSelect').value || null;
          const st = await this.browserMonitor.startMicrophone(devId);
          if (st.state === 'error' && st.error) {
            this._showBanner(st.error, 'error');
          } else {
            await this._populateDevices();
          }
        }
      }
    });

    // Simulated acoustic test source
    $('simSelect').addEventListener('change', async (e) => {
      const scene = e.target.value;
      if (!scene) return;
      this._hideBanner();
      if (this.mode === 'daemon') {
        const res = await this.daemonApi.startMonitor({ simulate: true });
        this.daemonStatus = res.monitor;
        this._renderMonitorState(res.monitor, 'daemon');
        this._showBanner('已启动后台模拟声源，观察实时频谱与确认次数。', 'info');
      } else {
        await this.browserMonitor.startSimulated(scene);
        this._showBanner(`已启动${this.browserMonitor.deviceName}，无需麦克风即可测试算法表现。`, 'info');
      }
      e.target.value = '';
    });

    // 5-second calibration
    $('btnCalibrate').addEventListener('click', async () => {
      this._showBanner('正在采集 5 秒环境底噪，请保持房间安静...', 'info');
      if (this.mode === 'daemon') {
        const res = await this.daemonApi.calibrate(5.0);
        if (res.monitor) this._renderMonitorState(res.monitor, 'daemon');
      } else {
        this.browserMonitor.calibrate(5.0);
      }
      setTimeout(() => this._hideBanner(), 5400);
    });

    // Sensitivity
    $('sensitivityGroup').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-sens]');
      if (!btn) return;
      const level = btn.dataset.sens;
      this._highlightSensitivity(level);
      if (this.mode === 'daemon') {
        const res = await this.daemonApi.updateConfig({ sensitivity: level });
        if (res.monitor) this.daemonStatus = res.monitor;
      } else {
        this.browserMonitor.setSensitivity(level);
      }
    });

    // Date navigation
    const shiftDate = (deltaDays) => {
      const [y, m, d] = this.selectedDate.split('-').map(Number);
      const dt = new Date(y, m - 1, d + deltaDays);
      this.selectedDate = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      $('datePicker').value = this.selectedDate;
      this.loadReportAndTrends();
    };
    $('btnPrevDay').addEventListener('click', () => shiftDate(-1));
    $('btnNextDay').addEventListener('click', () => shiftDate(1));
    $('btnToday').addEventListener('click', () => {
      this.selectedDate = todayDateStr();
      $('datePicker').value = this.selectedDate;
      this.loadReportAndTrends();
    });
    $('datePicker').addEventListener('change', (e) => {
      if (e.target.value) {
        this.selectedDate = e.target.value;
        this.loadReportAndTrends();
      }
    });

    // Night vs Day window toggle
    $('windowSwitch').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-win]');
      if (!btn) return;
      this.windowMode = btn.dataset.win;
      for (const b of $('windowSwitch').querySelectorAll('.seg-btn')) {
        b.classList.toggle('active', b.dataset.win === this.windowMode);
      }
      this.loadReportAndTrends();
    });

    // Seed Demo Data
    $('btnSeedDemo').addEventListener('click', async () => {
      if (this.mode === 'daemon') {
        await this.daemonApi.seedDemo(7);
      } else {
        await this.localStore.seedDemoHistory(7);
      }
      await this.loadReportAndTrends();
      this.switchTab('records');
      this._showBanner('已生成近 7 天演示睡眠记录，可以滑动时间轴或切换到「趋势」查看对比！', 'info');
    });

    // Sync local IndexedDB to optional Python server
    $('btnSyncServer').addEventListener('click', async () => {
      if (!this.daemonAvailable) return;
      const bundle = await this.localStore.exportBundle(30);
      const res = await this.daemonApi.syncBundle(bundle);
      if (res?.ok) {
        this._showBanner(
          `同步成功：合并 ${res.result.minutes_merged} 条分钟统计、${res.result.events_inserted} 条鼾声记录。`,
          'info'
        );
      }
    });

    // Exports & JSON Backup/Restore
    $('btnExportHtml').addEventListener('click', () => {
      const { startTs, endTs, label } = getWindowBounds(this.selectedDate, this.windowMode);
      if (this.mode === 'daemon') {
        window.location.href = `/api/export/html?start_ts=${startTs}&end_ts=${endTs}`;
      } else if (this.currentReport) {
        const html = reportToStandaloneHtml(this.currentReport, `SnoreGuard 鼾声监测报告 · ${label}`);
        this._downloadBlob(html, `snoreguard-report-${this.selectedDate}.html`, 'text/html;charset=utf-8');
      }
    });

    $('btnExportCsv').addEventListener('click', () => {
      const { startTs, endTs } = getWindowBounds(this.selectedDate, this.windowMode);
      if (this.mode === 'daemon') {
        window.location.href = `/api/export/csv?start_ts=${startTs}&end_ts=${endTs}`;
      } else if (this.currentReport) {
        const csv = reportToCsv(this.currentReport);
        this._downloadBlob(csv, `snoreguard-${this.selectedDate}.csv`, 'text/csv;charset=utf-8');
      }
    });

    $('btnExportJson').addEventListener('click', async () => {
      const bundle = await this.localStore.exportBundle(90);
      const payload = JSON.stringify({ exported_at: new Date().toISOString(), ...bundle }, null, 2);
      this._downloadBlob(payload, `snoreguard-backup-${todayDateStr()}.json`, 'application/json;charset=utf-8');
      this._showBanner('已导出近 90 天本机备份 JSON 文件。', 'info');
    });

    $('btnImportJson').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const res = await this.localStore.importBundle(data.minutes || [], data.events || []);
        this._showBanner(`恢复成功：导入 ${res.minutes} 条分钟记录与 ${res.events} 条鼾声事件。`, 'info');
        await this.loadReportAndTrends();
      } catch (err) {
        this._showBanner(`导入失败：文件格式无效 (${err?.message || err})`, 'error');
      }
      e.target.value = '';
    });

    $('btnClearLocal').addEventListener('click', async () => {
      if (!confirm('确定要清空本机浏览器中保存的所有监测记录吗？（不会影响已导出的备份文件）')) return;
      await this.localStore.clearAll();
      await this.loadReportAndTrends();
      this._showBanner('已清空本机监测记录。', 'info');
    });

    // Night Dim Overlay
    $('btnNightMode').addEventListener('click', () => this._enterNightMode());
    $('btnNightMode2').addEventListener('click', () => this._enterNightMode());
    $('nightOverlay').addEventListener('click', () => this._exitNightMode());
  }

  _enterNightMode() {
    $('nightOverlay').classList.add('active');
    const tick = () => {
      const d = new Date();
      $('nightClock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    tick();
    this.nightClockTimer = setInterval(tick, 1000);
  }

  _exitNightMode() {
    $('nightOverlay').classList.remove('active');
    if (this.nightClockTimer) {
      clearInterval(this.nightClockTimer);
      this.nightClockTimer = null;
    }
  }

  _tickElapsedClock() {
    const st = this.mode === 'daemon' ? this.daemonStatus : this.browserMonitor.getStatus();
    if (st && st.state === 'running' && st.started_at) {
      const elapsed = Date.now() / 1000 - st.started_at;
      $('orbTimer').textContent = `已监测 ${fmtElapsed(elapsed)}`;
    }
  }

  _downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _syncModeButtons() {
    $('btnModeBrowser').classList.toggle('active', this.mode === 'browser');
    $('btnModeDaemon').classList.toggle('active', this.mode === 'daemon');
    $('pillSourceMode').textContent = this.mode === 'browser' ? '📱 手机独立 PWA' : '🖥️ 后台守护服务';
    $('modeDesc').textContent =
      this.mode === 'browser'
        ? '完全在手机浏览器内独立运行，数据存于手机本地 IndexedDB，无需电脑。'
        : '远程查看并控制局域网 Python 24/7 后台监测服务。';
  }

  _highlightSensitivity(level) {
    for (const b of $('sensitivityGroup').querySelectorAll('.seg-btn')) {
      b.classList.toggle('active', b.dataset.sens === level);
    }
  }

  async _populateDevices() {
    const sel = $('deviceSelect');
    sel.innerHTML = '';
    if (this.mode === 'daemon' && this.daemonAvailable) {
      try {
        const res = await this.daemonApi.getDevices();
        const devs = res.devices || [];
        sel.innerHTML = '<option value="">系统默认麦克风</option>';
        for (const d of devs) {
          const opt = document.createElement('option');
          opt.value = String(d.id);
          opt.textContent = `${d.name}${d.is_default ? ' (默认)' : ''}`;
          sel.appendChild(opt);
        }
      } catch {
        sel.innerHTML = '<option value="">系统默认麦克风</option>';
      }
    } else {
      const devs = await this.browserMonitor.listMicrophones();
      sel.innerHTML = '<option value="default">手机默认麦克风</option>';
      for (const d of devs) {
        if (!d.id || d.id === 'default') continue;
        const opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = d.name;
        sel.appendChild(opt);
      }
    }
  }

  _connectSSE() {
    if (this.sse) this.sse.close();
    const es = new EventSource('/api/stream');
    es.addEventListener('status', (e) => {
      try {
        const st = JSON.parse(e.data);
        this.daemonStatus = st;
        if (this.mode === 'daemon') this._renderMonitorState(st, 'daemon');
      } catch {
        // ignore
      }
    });
    es.addEventListener('telemetry', (e) => {
      try {
        const m = JSON.parse(e.data);
        if (this.daemonStatus) {
          this.daemonStatus.state = m.state || 'running';
          this.daemonStatus.calibrating = m.calibrating;
          this.daemonStatus.session_snore_count = m.session_snore_count;
        }
        this._onTelemetry(m, 'daemon');
      } catch {
        // ignore
      }
    });
    es.addEventListener('snore', (e) => {
      try {
        this._onSnoreEvent(JSON.parse(e.data), 'daemon');
      } catch {
        // ignore
      }
    });
    this.sse = es;
  }

  _renderMonitorState(st, sourceMode) {
    if (sourceMode !== this.mode || !st) return;
    const isRunning = ['running', 'starting', 'reconnecting'].includes(st.state);

    const orb = $('btnToggleMonitor');
    orb.className = isRunning ? 'orb-btn running' : 'orb-btn';
    $('orbIcon').textContent = isRunning ? '⏹' : '🎙️';
    $('orbLabel').textContent = isRunning ? '停止监测' : '开始监测';
    if (!isRunning) {
      $('orbTimer').textContent = '点击调用麦克风';
    } else {
      this._tickElapsedClock();
    }

    $('btnCalibrate').disabled = !isRunning;
    const dot = $('liveDot');
    dot.className = isRunning ? 'status-dot active' : 'status-dot';
    $('nightDot').className = dot.className;

    if (st.calibrating) {
      $('pillStatusText').textContent = '校准中';
    } else if (st.state === 'running') {
      $('pillStatusText').textContent = st.simulate ? '模拟中' : '监测中';
    } else if (st.state === 'reconnecting') {
      $('pillStatusText').textContent = '重连中';
    } else {
      $('pillStatusText').textContent = '待机';
    }

    $('pillWakeLock').style.display = sourceMode === 'browser' && st.wake_lock ? 'inline-flex' : 'none';
    $('deviceHint').textContent = isRunning ? `${st.device_name} (${st.sample_rate || 16000}Hz)` : '点击上方圆键启动';

    if (st.sensitivity) this._highlightSensitivity(st.sensitivity);
    if (typeof st.session_snore_count === 'number') {
      $('valSessionCount').textContent = `${st.session_snore_count} 次`;
    }
    $('nightStatText').textContent = isRunning
      ? `正在监测 · 已识别 ${st.session_snore_count || 0} 次鼾声 · 零音频留存`
      : '监测已暂停';
  }

  _onTelemetry(m, sourceMode) {
    if (sourceMode !== this.mode || !m) return;
    this.waveHistory.push(m);
    if (this.waveHistory.length > 120) this.waveHistory.shift();

    $('valDb').textContent = m.rel_db.toFixed(1);
    $('valFloor').textContent = `${m.noise_floor_db.toFixed(1)} dB`;
    $('valScore').textContent = `${Math.round(m.frame_score * 100)}%`;
    $('valLowRatio').textContent = `${Math.round(m.low_ratio * 100)}%`;
    $('valCentroid').textContent = `质心 ${Math.round(m.centroid_hz)} Hz`;
    $('valSnr').textContent = `信噪比 ${m.snr_db >= 0 ? '+' : ''}${m.snr_db.toFixed(1)} dB`;
    if (typeof m.session_snore_count === 'number') {
      $('valSessionCount').textContent = `${m.session_snore_count} 次`;
    }

    const barPct = Math.max(0, Math.min(100, ((m.rel_db - 15) / 70) * 100));
    const floorPct = Math.max(0, Math.min(100, ((m.noise_floor_db - 15) / 70) * 100));
    $('dbBarFill').style.width = `${barPct}%`;
    $('dbFloorMarker').style.left = `${floorPct}%`;

    const badge = $('valStateBadge');
    const dot = $('liveDot');
    const orb = $('btnToggleMonitor');
    if (m.calibrating) {
      badge.className = 'badge mild';
      badge.textContent = '底噪校准中';
    } else if (m.in_burst) {
      badge.className = 'badge sev';
      badge.textContent = '检测到鼾声脉冲';
      dot.className = 'status-dot snoring';
      orb.className = 'orb-btn snoring';
    } else if (m.steady_noise) {
      badge.className = 'badge mild';
      badge.textContent = '已过滤稳态噪声';
      dot.className = 'status-dot active';
      orb.className = 'orb-btn running';
    } else {
      badge.className = 'badge quiet';
      badge.textContent = '安静监测中';
      dot.className = 'status-dot active';
      orb.className = 'orb-btn running';
    }
    $('nightDot').className = dot.className;

    if (this.activeTab === 'monitor') {
      drawLiveSpectrum($('canvasSpectrum'), m);
      drawLiveWaveform($('canvasWave'), this.waveHistory);
    }
  }

  _onSnoreEvent(_ev, sourceMode) {
    if (sourceMode !== this.mode) return;
    if (this._eventRefreshPending) return;
    this._eventRefreshPending = true;
    setTimeout(() => {
      this._eventRefreshPending = false;
      this.loadReportAndTrends(true);
    }, 1500);
  }

  async loadReportAndTrends(silent = false) {
    const { startTs, endTs, label } = getWindowBounds(this.selectedDate, this.windowMode);
    try {
      if (this.mode === 'daemon' && this.daemonAvailable) {
        const [repRes, trRes] = await Promise.all([
          this.daemonApi.getReport(startTs, endTs),
          this.daemonApi.getTrends(14),
        ]);
        if (repRes?.ok) {
          this.currentReport = repRes.report;
          this.currentReport.label = this.currentReport.label || label;
        }
        if (trRes?.ok) this.currentTrends = trRes.trends || [];
      } else {
        const [rep, tr] = await Promise.all([
          this.localStore.getWindowReport(startTs, endTs, label),
          this.localStore.getDailyTrends(14),
        ]);
        this.currentReport = rep;
        this.currentTrends = tr;
      }
      this._renderReport();
      this._renderTrendsSummary();
      this._redrawVisibleCharts();
    } catch (err) {
      if (!silent) this._showBanner(`加载记录失败：${err?.message || err}`, 'error');
    }
  }

  _renderTrendsSummary() {
    const active = (this.currentTrends || []).filter((d) => d.monitoring_min > 0);
    $('trendDays').textContent = `${active.length} 天`;
    if (!active.length) {
      $('trendAvgMin').textContent = '0 分';
      $('trendMaxScore').textContent = '最高日评分 --';
      return;
    }
    const avgMin = active.reduce((a, d) => a + d.snore_min, 0) / active.length;
    const maxScore = Math.max(...active.map((d) => d.snore_score));
    $('trendAvgMin').textContent = `${avgMin.toFixed(1)} 分钟`;
    $('trendMaxScore').textContent = `最高日评分 ${maxScore} / 100`;
  }

  _renderReport() {
    const rep = this.currentReport;
    if (!rep) return;
    const s = rep.summary;

    const gradeMeta = {
      quiet: ['安静无鼾', '#10b981', 'quiet'],
      mild: ['轻度鼾声', '#f59e0b', 'mild'],
      moderate: ['中度鼾声', '#f97316', 'mod'],
      severe: ['重度鼾声', '#ef4444', 'sev'],
    };
    const [gLbl, gColor, gCls] = gradeMeta[s.grade] || ['未知', '#94a3b8', 'quiet'];

    $('kpiScore').innerHTML = `<span style="color:${gColor}">${s.snore_score}</span><span style="font-size:0.9rem;color:#64748b;font-weight:500;"> /100</span>`;
    $('kpiGradeBadge').className = `badge ${gCls}`;
    $('kpiGradeBadge').textContent = s.monitoring_sec > 0 ? gLbl : '暂无数据';
    $('kpiGradeSub').textContent = `轻度 ${s.severity_counts.mild} · 中度 ${s.severity_counts.moderate} · 重度 ${s.severity_counts.severe}`;
    $('windowLabel').textContent = this.windowMode === 'night' ? '跨夜 21:00–11:00' : `${this.selectedDate} 全天`;

    $('kpiSnoreDur').textContent = fmtDurationCn(s.snore_duration_sec);
    $('kpiSnorePct').textContent = `占有效监测 ${s.snore_percent.toFixed(1)}%`;

    $('kpiMonDur').textContent = fmtDurationCn(s.monitoring_sec);
    $('kpiAmbient').textContent = s.avg_ambient_db > 0 ? `底噪 ${s.avg_ambient_db.toFixed(1)} dB` : '暂无底噪';

    $('kpiCount').textContent = `${s.snore_count} 次`;
    $('kpiEpisodes').textContent = `${s.episode_count} 个连续发作段`;

    $('kpiPeak').textContent = s.peak_db > 0 ? `${s.peak_db.toFixed(1)} dB` : '-- dB';
    if (s.longest_episode) {
      const le = s.longest_episode;
      $('kpiLongest').textContent = `最长 ${fmtDurationCn(le.span_sec)} (${fmtTimeHM(le.start_ts)})`;
    } else {
      $('kpiLongest').textContent = '最长连续：无';
    }

    // Mobile Episode Cards
    const list = $('episodesList');
    const eps = rep.episodes || [];
    $('episodesSummaryHint').textContent = `共 ${eps.length} 段`;
    if (!eps.length) {
      list.innerHTML = '<div class="empty-state">该时段内未检测到确认的鼾声发作段</div>';
      return;
    }

    const sevBadge = {
      1: '<span class="badge mild">轻度</span>',
      2: '<span class="badge mod">中度</span>',
      3: '<span class="badge sev">重度</span>',
    };
    list.innerHTML = eps
      .map(
        (ep, i) => `
      <div class="ep-card">
        <div class="ep-top">
          <span class="ep-time">#${i + 1} · ${fmtTimeHMS(ep.start_ts)} – ${fmtTimeHMS(ep.end_ts)}</span>
          ${sevBadge[ep.max_severity] || ''}
        </div>
        <div class="ep-meta">
          <span>⏱️ 跨度 ${fmtDurationCn(ep.span_sec)}</span>
          <span>🔊 ${ep.snore_count} 次 (${fmtDurationCn(ep.snore_active_sec)})</span>
          <span>📈 峰值 ${ep.peak_db.toFixed(1)} dB</span>
          <span>🫀 节律 ${Math.round((ep.avg_rhythm || 0) * 100)}%</span>
        </div>
      </div>`
      )
      .join('');
  }
}

const app = new SnoreGuardMobileApp();
app.init();
