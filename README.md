# 🌙 SnoreGuard · 手机网页版鼾声监测仪 (Mobile PWA)

[![Deploy to GitHub Pages](https://img.shields.io/badge/Deploy-GitHub%20Pages-222222?logo=github)](https://pages.github.com/)
[![Zero Audio Storage](https://img.shields.io/badge/Privacy-Zero%20Audio%20Stored-10b981)](#-隐私与数据安全)
[![Zero Dependencies](https://img.shields.io/badge/Build-Zero%20Dependencies-38bdf8)](#-项目结构)
[![License: MIT](https://img.shields.io/badge/License-MIT-6366f1)](./LICENSE)

**SnoreGuard** 是一款专为手机打造的**零安装、零后端、纯静态网页版 App（PWA）**，打开即可调用手机麦克风进行全夜 / 24 小时鼾声声学监测，并在手机本地生成直观的睡眠呼吸记录。

> 🔒 **极致隐私**：所有音频仅在浏览器内存中实时计算声学特征后立即丢弃，**从不录制、存储或上传任何原始音频**。数据全部保存在你的手机本地（IndexedDB），断网也可离线运行。

---

## ✨ 核心特性

- **📱 原生手机 App 体验**：底部 4 标签单手导航（`监测` / `记录` / `趋势` / `设置`），适配 iPhone 灵动岛与底部安全区，支持 **添加到主屏幕** 全屏离线运行。
- **🎙️ 全平台调用麦克风**：基于 Web Audio API（`AudioWorklet` + `ScriptProcessor` 自动降级），兼容 **iOS Safari** 与 **Android Chrome**，自动关闭浏览器降噪与自动增益以保留真实声学特征。
- **🌙 过夜保活设计**：内置 **Screen Wake Lock 防息屏锁** + **纯黑 OLED 床头暗屏时钟模式**，防止手机自动锁屏中断麦克风，同时极低功耗不刺眼。
- **🧠 纯轻量声学 DSP 算法（零 AI 模型下载）**：
  - **自适应环境底噪**：支持一键 5 秒房间校准，空调/风扇等持续稳态噪声自动吸收为基准，避免误报。
  - **多维频谱与节律验证**：50–500 Hz 鼾声核心频段能量占比、高频抑制（过滤说话/餐具声）、50/60 Hz 工频抑制、0.32–4.2s 脉冲分割 + 1.8–9.5s 呼吸周期节律验证。
- **📊 直观可视化记录 & 一键导出**：
  - 0–100 综合鼾声评分、**跨夜睡眠视图（21:00–次日 11:00）** 与 **全天 24 小时视图** 一键切换。
  - **手指跟手滑动**的分钟级全景热力轴、分时段打鼾与声强双轴图、卡片式发作段明细、近 14 天趋势对比。
  - 支持一键导出 **单文件离线 HTML 报告**、**CSV 表格** 以及 **JSON 备份/恢复**。
  - 内置 **模拟测试声源** 与 **7 天演示数据**，无需等到晚上即可立即测试全部功能。

---

## 🚀 3 步部署到 GitHub Pages（免费获得手机 HTTPS 网址）

> 💡 现代手机浏览器（iOS Safari / Android Chrome）要求网页通过 **`https://`** 访问才允许授权麦克风，GitHub Pages 会自动提供免费 HTTPS 证书。

### 方式一：网页直接上传（最简单，无需安装 Git）

1. 登录 GitHub，点击右上角 **`+` → `New repository`**，创建一个公开仓库（如 `snoreguard`）。
2. 进入新仓库，点击 **`uploading an existing file`**，将本文件夹内的**所有文件与目录**直接拖入上传并点击 **`Commit changes`**。
3. 打开仓库的 **`Settings` → `Pages`**：
   - 在 **Build and deployment → Source** 选择 **`Deploy from a branch`**，分支选 **`main`**、目录选 **`/ (root)`**，点击 **Save**（或选择 **`GitHub Actions`** 自动触发内置工作流）。
4. 等待约 1 分钟，页面顶部会出现你的专属手机网址：
   ```text
   https://<你的GitHub用户名>.github.io/<仓库名>/
   ```

### 方式二：Git 命令行推送

```bash
cd snoreguard-mobile-github
git init -b main
git add .
git commit -m "feat: initial SnoreGuard Mobile PWA"
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

随后在仓库 **`Settings → Pages`** 中选择 **`GitHub Actions`**（已内置 `.github/workflows/pages.yml`）或 **`Deploy from a branch (main / root)`** 即可自动上线。

---

## 📲 手机安装与过夜使用指南

1. 用手机浏览器打开你的 GitHub Pages 网址：
   - **iPhone (Safari)**：点击底部 **分享** 按钮 → 选择 **「添加到主屏幕」** → 从桌面图标全屏打开。
   - **Android (Chrome / Edge)**：进入 App 内 **「⚙️ 设置」** → 点击 **「⬇️ 一键安装到手机主屏幕」**（或浏览器菜单 → 添加到主屏幕）。
2. **首次快速验证**：
   - 在 **「🎙️ 监测」** 页点击「🧪 一键试跑内置模拟声源」，可立即观察实时频谱、稳态噪声过滤与鼾声计次效果；
   - 在 **「📈 趋势」** 页点击「✨ 生成 7 天演示睡眠记录」，可预览全套图表与离线报告导出。
3. **夜间真实监测建议**：
   - 手机接通充电器，放于床头 30–80 cm 处，麦克风朝向自己。
   - 点击中间大圆键 **「开始监测」** 并允许麦克风权限 → 安静 5 秒点击 **「🎯 5秒底噪校准」**。
   - 点击右上角 **「🌙 暗屏」** 进入床头纯黑极暗时钟界面（避免系统锁屏中断麦克风，同时保护眼睛并省电）。
   - 次日轻触屏幕退出暗屏，点击 **「停止监测」**，切换到 **「📊 记录」** 即可查看整夜跨夜睡眠报告。

---

## 🔒 隐私与数据安全

| 项目 | 说明 |
| --- | --- |
| 原始音频 | **绝不录制、绝不保存、绝不上传**（仅在内存中逐帧做 FFT 特征提取后丢弃） |
| 数据存储位置 | 100% 存储在你手机浏览器的本地 **IndexedDB** 中，无任何第三方服务器或统计代码 |
| 存储占用 | 每天仅约 **85 KB**（1440 条分钟指标 + 发作段元数据），可连续记录数年 |
| 换机迁移 | 在「⚙️ 设置」中随时导出/恢复 JSON 备份文件，或导出单文件离线 HTML 报告 |

---

## 📁 项目结构

纯静态零构建、零外部 CDN 依赖，完全兼容 GitHub Pages 子路径部署：

```text
.
├── index.html                  # 手机网页版 App 主界面（4 标签页 + 暗屏层）
├── styles.css                  # 移动端深色护眼主题与安全区适配
├── manifest.webmanifest        # PWA 应用清单（支持添加到主屏幕）
├── sw.js                       # Service Worker 离线缓存
├── icon.svg                    # 矢量 App 图标
├── .nojekyll                   # 禁用 Jekyll 解析，直接托管静态资源
├── .github/workflows/pages.yml # GitHub Pages 自动部署工作流
├── LICENSE                     # MIT 开源协议
└── js/
    ├── dsp.js                  # 纯 JS Radix-2 FFT + 自适应底噪 + 呼吸节律鼾声检测引擎
    ├── audio.js                # iOS/Android Web Audio 采集 + Wake Lock 防休眠
    ├── store.js                # IndexedDB 本地存储 + 离线 HTML/CSV/JSON 导出
    ├── charts.js               # 零依赖高分屏 Canvas 触控图表（频谱/波形/热力轴/趋势）
    └── app.js                  # 4 标签页交互控制器与 PWA 安装引导
```

---

## ⚠️ 免责声明

本程序仅用于个人日常睡眠呼吸声学观察与生活习惯参考，**不构成任何临床医疗诊断或治疗依据**。如存在严重打鼾、夜间憋醒或疑似睡眠呼吸暂停（OSA），请及时前往正规医院呼吸科或睡眠医学中心就诊。
