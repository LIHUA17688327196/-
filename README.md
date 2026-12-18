# 网页随心

网页随心是一个在浏览器里手工标记视频区间、把「输出规格」和「提取音频」作为整批节点接入固定流程的小工具。每个片段从排队、编码到校验、重试和下载都有明确状态。

它不做 AI 自动剪辑，剪哪里由人决定；系统负责把多个片段的处理过程变得可靠、可交付。

![网页随心 · 完成一轮真实运行后的工作台](docs/screenshots/overview.png)

截图来自实际界面：`examples/demo.mp4` → 三个手动区间 → 720p / 4 Mbps MP4 + MP3 → 一轮 FFmpeg 任务完成，6 个产物通过 ffprobe 校验。页面上的状态和产物都来自这一轮实际运行。

---

## 它能做什么

- 单页中文工作台：顶部运行栏、左侧节点库、中间节点画布 + 可展开时间轴/交付台、右侧检查器。
- 真实导入：本地文件始终可用，支持点击或拖入；导入后由 `ffprobe` 按内容校验，不信扩展名。网页链接为实验性增强路径。
- 自动解析与预览：读取时长、显示分辨率、旋转、帧率、视频/音频编码、容器等真实元数据；生成可跳转预览与 12 张真实时间轴缩略图。遇到浏览器无法直接播放的格式时自动生成 H.264/AAC 预览代理。
- 手动标记：真实预览播放/暂停/跳转，播放头设入点/出点，拖动区间两端，直接输入秒数；可重命名、删除、添加区间（默认「片段 01、片段 02…」）。校验定位到具体片段：越界、反向、过短、重叠、超 20 个、空名称。
- 有限可编排：主流程固定为 `素材导入 → 解析与预览 → 标记片段 →〔输出规格〕→〔提取音频〕→ 导出交付`。只能增删两个整批节点，每种最多一个；自动插入/重连；节点可拖动，可自动整理；不存在任意连线接口。
- 输出规格（整批统一）：原始 / 1080p / 720p / 480p（按短边、只缩小、不放大、等比、偶数尺寸）；自动 / 2 / 4 / 8 Mbps 目标码率；MP4（H.264 + AAC 128k）或 WebM（VP9 + Opus 96k）；保持源帧率；处理旋转素材。
- 提取音频（整批统一）：
  - 仅提取音频：只交付音频，输出规格节点保留并显示「已跳过：本次只输出音频」；
  - 保留视频并额外提取音频：每片段同时产出视频 + 音频；
  - MP3 192 kbps / M4A AAC 192 kbps / WAV 16-bit PCM；
  - 音频直接从原始素材的对应区间提取；
  - 源素材没有音轨时在运行前拒绝，不创建必然失败的任务。
- 真实批处理：每个区间是独立任务，按时间轴顺序入队；默认并发 2，可设为 1–4；失败隔离，只重试失败片段；成功片段不重跑、产物不丢失。
- 严格交付：成功前检查文件存在、非空、`ffprobe` 可读且流匹配；视频/音频同时要求时二者都通过才算片段成功；失败片段不暴露半成品。
- 最新一轮交付台：按片段分组，内嵌视频/音频播放、单文件下载、「下载全部成功产物」ZIP。部分成功时 ZIP 只包含成功产物，文件名/界面明确标注「部分完成」。ZIP 内只有成功产物，不夹带清单或占位文件。
- 过期语义：修改素材、区间（含名称）或节点参数后，当前结果立即标为「已过期」；主导出与 ZIP 下线，旧结果只进入明确标注的「上次结果（已过期）」区域。重新运行后旧一轮文件和入口全部被替换。
- 可靠性设计：运行中锁定素材、区间、节点与设置；SSE 实时推送，断线时自动重连并降级为 1.5 秒完整快照轮询；完整快照幂等替换，不会重复计数；运行中离开页面触发 `beforeunload` 确认。
- 明确不持久化：项目、任务状态只在进程内；刷新/关闭页面不会恢复任何项目、区间、结果或产物引用，不使用 `localStorage`。临时文件按 TTL 清理。

第二张界面图（运行前的标记时间轴 + 两个节点配置）：

![标记时间轴与节点配置](docs/screenshots/timeline-workbench.png)

---

## 技术架构

```
React 19 + TypeScript + Vite                 Node.js + TypeScript + Fastify
@xyflow/react（节点画布）   ── /api ──▶       ├─ ProjectStore：单页项目、统一状态机、运行队列/并发、锁、TTL
Zustand（页面内状态）                       ├─ MediaService：ffprobe 元数据、预览代理、缩略图
原生 HTML5 video/audio 预览                 ├─ FFmpeg executor：spawn 参数数组、进度解析、严格产物校验
EventSource（SSE）+ 轮询降级                 ├─ 内存调度器：最多 2（可配 1–4）个片段任务并发
                                             ├─ LinkImporter：公网校验、DNS 固定、手动重定向、内容类型/大小/超时
                                             └─ 本机临时目录：.tmp/suixin-data/<短 ID>/...
```

- 前端：`src/`：`App.tsx`、`store.ts`、`components/FlowCanvas.tsx`、`Timeline.tsx`、`DeliveryDock.tsx`、`Inspector.tsx` / `InspectorPanels.tsx`、`ImportPanel.tsx`；`styles.css` 是一套完整的响应式设计系统。
- 后端：`server/`：`app.ts`（Fastify 路由/静态资源/SSE/下载）、`store.ts`（内存状态 + 调度 + 过期与 TTL）、`executor.ts` / `ffmpeg.ts`（真实转码与校验）、`media.ts`（素材处理）、`views.ts`（唯一的节点/整体状态计算）、`validation.ts`、`links.ts`、`naming.ts`。
- 共享类型/约束：`shared/types.ts`、`shared/pipeline.ts`、`shared/format.ts`。
- 测试：`tests/unit`、`tests/integration`、`tests/e2e`。Playwright 失败注入只存在于独立的 `server/test-harness.ts`；生产入口不会 import 它。
- 实时状态：所有任务/节点/整体状态均由服务端 `ProjectStore` 与 `views.ts` 计算后随快照返回；前端不自行编造进度或成功状态。只有任务的 `report()` 收到 FFmpeg `-progress pipe:1` 的 `out_time_us` 后才会更新百分比；阶段切换前显示不确定进度。
- 存储：`dataDir` 下使用 20 位随机短 ID 的目录（`p…` 项目、`a…` 素材、`r…` 运行、`t…` 任务），避免 Windows 上 FFmpeg 子进程受 260 字符路径限制；文件名/目录名不采用用户输入路径。用户输入只作为校验后的展示名/产物显示文件名。
- FFmpeg 调用：始终 `child_process.spawn(command, args[])`，不经过 shell；`-ss` 输入侧精确定位后重编码（非关键帧复制），MP4 使用 `-movflags +faststart`，旋转由 FFmpeg 自动应用。产物写完后统一用 `ffprobe` 独立复核。

主要 API：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `POST` | `/api/projects` | 创建一次新的单页会话/项目 |
| `GET` | `/api/projects/:id` | 获取完整快照（节点、整体状态、当前运行） |
| `GET` | `/api/projects/:id/events` | SSE `snapshot` 事件（初始 + 每次真实状态变化） |
| `POST` | `/api/projects/:id/asset` | 本地素材上传（multipart） |
| `POST` | `/api/projects/:id/asset/url` | 实验性链接导入 |
| `DELETE` | `/api/projects/:id/asset` | 移除素材并清空区间/结果 |
| `POST/PATCH/DELETE` | `/api/projects/:id/segments…` | 手动片段增改删 |
| `PATCH` | `/api/projects/:id/settings` | 最小时长、并发数（1–4） |
| `POST/PATCH/DELETE` | `/api/projects/:id/nodes…` | 添加/配置/移除可选节点 |
| `POST` | `/api/projects/:id/edges` | 明确拒绝手动连线（422，不改变状态） |
| `POST` | `/api/projects/:id/runs` | 校验通过后创建一轮运行并入队 |
| `POST` | `/api/projects/:id/runs/:runId/tasks/:taskId/retry` | 只重试失败且未过期的片段 |
| `GET` | `…/artifacts/:artifactId/file` / `download` | 支持 Range 的内联文件 / 附件下载 |
| `GET` | `/api/projects/:id/runs/:runId/zip` | 最新且未过期运行的成功产物 ZIP |
| `GET` | `/api/health` | 能力与二进制健康信息 |

### 统一状态机

- 节点/整体状态：`unconfigured` 未配置、`ready` 待运行、`queued` 排队中、`running` 运行中、`success` 成功、`partial_failure` 部分失败、`failed` 失败、`skipped` 已跳过、`stale` 已过期。
- 任务状态：`queued → processing → success | failed`；每个处理中任务带真实的阶段（`prepare`、`video`、`audio`、`verify`）、阶段文案、真实进度和尝试次数。
- 下游节点不虚报进度：任务还没走到「音频」阶段时，提取音频节点显示排队/等待阶段，不会出现假的运行百分比；对应的连线只有任务真实处于该阶段时才流动。节点卡片只有在 `running` 且进度可计算时才显示真实进度条，否则显示真实产物数量或摘要。
- 运行中任何配置写操作在服务端返回 `409 RUN_LOCKED`，且不改变快照；前端同时禁用相关控件。
- 过期签名包含素材 ID、每个区间的名称/起止、输出规格、音频配置、最小时长；不包含项目名称和并发数（它们不改变产物字节/内容）。改回完全相同的配置时，旧结果重新匹配当前签名。
- 重试只在当前轮结束、未过期且任务为 `failed` 时允许；成功任务返回 `409 TASK_NOT_FAILED`。重试只清理并重跑该任务目录。
- 新运行会删除上一轮目录并替换 `currentRun`；旧产物 URL 立即 404。

---

## 启动与构建

### 环境要求

- Node.js ≥ 22.19（本项目在 Windows 11 / Node `24.22.0` / npm `11.19.1` 上开发与验证；Node 版本要求来自 undici 8）。
- FFmpeg + FFprobe，需要包含：`libx264`、原生 `aac`、`libvpx-vp9`、`libopus`、`libmp3lame`、`pcm_s16le`。
- 默认不需要手工安装 FFmpeg：`@ffmpeg-installer/ffmpeg` 与 `ffprobe-static` 随 npm 依赖提供可执行文件（本机验证为 FFmpeg `N-92722-gf22fcd4483` / FFprobe `4.0.2`）。也可以用 `FFMPEG_PATH` / `FFPROBE_PATH` 指向系统或自选版本。
- 桌面 Chrome 或 Edge（E2E 使用已安装的 Chrome，`channel: 'chrome'`）。

### 安装

```powershell
npm install
# 若当前环境的 npm 禁止运行安装脚本，可用：
# npm install --ignore-scripts
```

说明：默认 FFmpeg/FFprobe 二进制分别打包在 `@ffmpeg-installer/win32-x64` 与 `ffprobe-static` 包中，`--ignore-scripts` 不会影响它们（npm 只可能跳过可选的 postinstall；本项目验证时即采用该方式）。缺失可执行文件时，启动会打印中文安装说明并退出。

### 开发模式

```powershell
npm run dev
# 打开 http://127.0.0.1:5173
# 后端 API: http://127.0.0.1:8787（Vite 代理 /api）
```

也可以分别运行 `npm run dev:server` 与 `npm run dev:web`。

### 生产构建与启动（已验证）

```powershell
npm run build
npm start
# 打开 http://127.0.0.1:8787
```

`npm start` 等价于 `node dist/server/server/index.js`。启动时会先检查并打印 FFmpeg/FFprobe 版本；二进制缺失时会给出安装说明并退出。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 生产/API 端口 |
| `HOST` | `127.0.0.1` | 监听地址（本地演示默认仅回环） |
| `SUIXIN_DATA_DIR` | `<cwd>/.tmp/suixin-data` | 临时数据目录；可含空格/中文（已测） |
| `SUIXIN_TTL_MINUTES` | `180` | 无访问且无运行中的项目/临时文件 TTL |
| `SUIXIN_MAX_UPLOAD_MB` | `1024` | 本地视频上传大小上限 |
| `SUIXIN_MAX_URL_MB` | `300` | 直链下载大小上限 |
| `SUIXIN_LINK_TIMEOUT_SEC` | `120` | 链接下载总超时 |
| `SUIXIN_MAX_REDIRECTS` | `3` | 直链最大重定向次数 |
| `FFMPEG_PATH` / `FFPROBE_PATH` | 包内置二进制 | 覆盖媒体工具路径（可含空格/中文） |
| `VITE_API_TARGET` | `http://127.0.0.1:8787` | 开发模式下 Vite 代理目标 |
| `E2E_PORT` / `E2E_DATA_DIR` | `8793` / `.tmp/e2e-data` | 仅 E2E 测试 harness 使用 |

TTL 清理由 60 秒定时器与访问时检查执行；正在运行的项目不会被清理。刷新/关闭页面后旧项目仍会按 TTL 自生自灭，但客户端不会再拿到它的 ID，也不会使用 `localStorage`、cookie 或 URL 状态去恢复。

---

## 测试命令与实际结果

### 命令

```powershell
npm run typecheck        # 前端 + 后端 TypeScript 严格检查
npm run test:unit        # 仅单元测试
npm run test:integration # 真实 FFmpeg/FFprobe 集成测试（含受控测试替身调度器）
npm test                 # 全部 Vitest：单元 + 集成
npm run test:e2e         # 先 build，再用 Playwright 驱动安装的 Chrome 跑 6 条端到端流程
```

E2E 需要的 Chrome 不在 npm 依赖里：配置使用 `channel: 'chrome'`。若本机没有 Chrome，可运行 `npx playwright install chrome`，或把 `playwright.config.ts` 的 channel 换成可用的 Chromium。E2E 会临时占用 `8793` 端口，结束后自动关闭。

### 本次实际验证记录（2026-12-18，Windows 11 / Node 24.22.0 / Chrome headless）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过（服务端 tsc + Vite 生产构建） |
| `npx vitest run` | 7 个测试文件、68 个测试全部通过，约 13 秒 |
| `npm run test:e2e` | 6 条 Playwright 流程全部通过，约 31 秒 |
| `npm start` 生产服务冒烟 | 通过：加载构建后的前端、上传 `examples/demo.mp4`、真实运行 1 个区间、点击 ZIP 下载成功 |
| 公网直链手工冒烟（非自动测试） | 通过 SSRF 校验与直链下载器实际下载了 MDN CC0 `flower.mp4`（1,128,375 字节；ffprobe 识别为 960×540、H.264/AAC、5.055 秒）。外网地址可能变化，不纳入自动化前置条件 |

### 测试覆盖重点（68 Vitest + 6 Playwright）

- 单元（53）：区间/节点/设置校验与逐片段定位；配置签名与过期；文件名清理（Windows 保留名、路径穿越、空格/中文）与重名处理；SSRF 守卫（20 种非法 URL/IP + 私网/混合 DNS）；可控测试适配器 + 本地 HTTP 服务的成功/失败/超限/越界路径；统一节点状态机与连线激活；FFmpeg 参数构造（码率目标、编码器、缩放表达式、进度换算）。
- 集成（15，使用真实 FFmpeg/FFprobe）：
  - 上传：按内容校验（伪装 `.mp4` 被拒且旧素材不变）；真实元数据；视频 Range 206；12 张缩略图；MKV 自动生成 H.264/AAC 预览代理；
  - 默认规格 3 片段：观察到 2 个处理中 + 第 3 个排队、最大并发 2、真实进度值；三个产物均 ffprobe 校验 H.264/AAC、1920×1080、30 fps、时长正确；ZIP 恰好 3 个文件；
  - 720p / 4 Mbps MP4 → 1280×720 H.264/AAC；WebM 480p → 真实 VP9/Opus、854×480；切换配置后旧产物 404；ZIP 与旧入口失效；
  - 竖屏 360×640 选择 1080p 不放大；旋转元数据 90° 输出为 360×640 且清除旋转；无音轨素材输出无音轨视频；无音轨 + 提取音频节点在运行前被 422 拒绝且不创建任务；
  - 纯色分段素材跨边界裁切：1.4–2.6 秒片段的开头为红、后半为绿，4.3–5.5 秒为蓝；时长误差在帧容差内；
  - 保留视频 + 音频：每片段 MP4 + MP3；改为仅音频 M4A 后只交付音频且输出节点 `skipped`；再改 WAV 验证 PCM 16-bit；
  - 非法配置/重叠/过短在创建任何任务前拒绝；
  - 受控执行器：最大并发 2、执行顺序 1→2→3、运行中所有编辑 409 且快照不变；第 2 个任务首次失败 → 2 成功/1 失败 → 只重试第 2 个 → 原成功产物 ID 不变；
  - 数据目录与上传名含空格/中文的真实转码；节点/连线 API 不变量（重复节点、未知类型、非法连线、非法参数全部拒绝且快照不变）；TTL 清理；
  - 链接 API：`file:`、localhost、内网无效、畸形链接、YouTube/Bilibili（未启用）的可读拒绝；测试适配器 502 失败后素材仍为空，本地上传照常成功；测试适配器成功下载后继续用真实 FFmpeg 跑出交付物。
- Playwright（6）：
  1. 完整主流程（长素材上传 → 3 个手标区间 → 两个节点 720p/4 Mbps + MP3 → 观察 2 处理中/1 排队、高亮连线与节点真实进度 → `beforeunload` 运行中阻止、完成后不阻止 → 6 个产物、内嵌视频真实播放、音频可读、单文件下载与 ffprobe 校验 → ZIP 仅含 6 个真实成功文件 → 刷新后不恢复）；
  2. 测试替身让第 2 个片段失败一次：部分完成、只含 2 个成功文件的「部分完成」ZIP、点击重试只执行 2:2、原成功 artifact ID 不变；改区间后过期、主导出隐藏、展开「上次结果（已过期）」；再运行 ROUND 02 并让旧产物/旧 ZIP 404；
  3. 链接被拒绝的可读提示 + 「改用本地文件」焦点落到本地入口 + 本地素材成功进入流程；
  4. 真实预览播放/暂停、播放头设入/出点、出现定位到片段的过短错误、拖动结束手柄、重叠双片段标错并禁用运行、删除冲突片段恢复、最短时长配置、键盘 Enter 选中节点、移除素材二次确认与清空；
  5. 画布节点拖动、自动整理回到合法布局、移除可选节点后可见连线重连；
  6. 阻断 EventSource：界面保持重连提示并靠 1.5 秒轮询完成真实运行，不重复计数。

测试替身说明：`server/test-harness.ts` 只供 E2E 使用，包住真实执行器，仅在第 2 个片段首次尝试时抛出「测试替身注入：模拟编码器临时故障」。失败任务不会被记为成功，重试仍走真实 FFmpeg；生产服务没有该端点。

### 未验证的真实外部依赖

- YouTube / Bilibili 页面解析：未启用、未验证。基础环境无 `yt-dlp`，本项目也未集成它（见下节风险说明）。界面明确标注为未启用，不会把平台链接宣传成可用能力。
- 公网直链是尽力而为：直链下载器已通过 SSRF 单元测试，并手工成功下载了 MDN CC0 样例；不同 CDN 的重定向、限速、超时、鉴权、HLS、某些 Content-Type 尚未穷举。自动化测试使用本地 HTTP 服务与可控适配器，不依赖外网。
- 系统 FFmpeg 新版本 / macOS / Linux 未实机验证；本次使用包内置的 FFmpeg 4.1 构建与 Windows 11。
- 浏览器原生 beforeunload 确认框外观未自动化点击验证；已验证运行中派发可取消 `beforeunload` 事件会被 `preventDefault()`，完成后不会。

---

## 真实能力边界与取舍

1. 平台页面解析默认不支持（有意取舍）。当前只支持公开 `http/https` 单文件视频直链。YouTube/Bilibili 页面解析若要接入 `yt-dlp`，会引入以下风险：平台频繁变更导致失效；登录/Cookie/付费墙/DRM/地区限制的合规边界；若把平台抓取交给 yt-dlp，其内部重定向与站点访问不再全程受本项目固定 DNS 的 SSRF 约束；大文件/超时控制也更复杂。因此本版选择「本地文件为第一路径 + 公网直链安全实现 + 不启用平台页面」的保守方案，并在界面固定提示：网页链接解析属于尽力支持；演示请优先使用本地文件。
2. 直链安全措施：只允许 `http/https`；拒绝凭据、localhost/`.local` 等主机名、所有非公网 IP 与私网/mixed DNS 结果；每个重定向手动校验并以 `undici` 自定义 `lookup` 固定到已验证的公网地址；最多 3 次重定向；120 秒总超时；300 MB 上限；拒绝 HTML/JSON/文本与 HLS `.m3u8`/mpegurl。直链地址不会进入 shell，也不会成为服务器文件路径。适配器返回的文件路径必须位于本次临时目录且大小受限。
3. 并发范围 1–4，默认 2；用户可在「标记片段」检查器调整。一次最多 20 个区间固定不开放上限修改（需求中的「默认最多 20」取简单方案）。最小时长可配 0.1–30 秒，默认 0.5 秒。
4. 空输出规格配置不等于不输出视频：未添加输出规格时固定输出 MP4 H.264/AAC、源分辨率、源帧率、自动质量（x264 CRF 21，`veryfast`）；没有音轨则 `-an`。添加后默认 `原始 / 自动 / MP4`。自动质量不承诺固定文件大小。
5. 码率是目标值：2/4/8 Mbps 通过 `-b:v`、`-maxrate 1.2×`、`-bufsize 2×` 设置；实际大小随画面复杂度浮动，界面已标注「近似目标」。WebM 自动模式为 `-b:v 0 -crf 32`，MP4 自动为 CRF 21。
6. 重试时机：同一轮还有任务处理中时，失败项的重试按钮暂不可用；整轮结束后才可重试，避免调度与并发上限混乱。过期轮次不能重试，只能重新运行。
7. 过期规则：修改素材、区间（名称也算，因为影响交付文件名）、节点配置或最小时长会使当前轮立即过期；修改项目名称或并发数不会使已完成结果过期。改回相同配置签名可重新匹配。过期后用「上次结果（已过期）」只提供查看与单文件下载；ZIP 与重试不提供。新一轮运行开始后旧一轮从界面和服务端入口消失。
8. 节点进度语义：输出/音频/导出节点只有在任务确实到达或越过对应阶段时才显示「运行中」；进度百分比仅在该节点自己的阶段正在由 FFmpeg 处理时展示，其他时候显示真实的产物数量/等待说明。整体进度是所有任务真实进度的平均（排队为 0）。
9. 输入与预览：本地上传支持容器/编码由实际 FFmpeg 构建决定（本项目验证了 MP4、MKV）。能直接被浏览器播放的 H.264/AAC MP4 使用原文件作为预览（支持 Range）；其他容器/编码生成 H.264/AAC 预览代理（短边最多 720p，不放大）。图片、无视频轨文件、空文件会被拒绝。预览代理与缩略图会随素材导入真实生成，不占用「运行」按钮。
10. 无历史/多项目管理：只保留当前单页会话的单项目、当前轮。关闭标签页/刷新会开启新会话。
11. 临时文件 TTL 默认 180 分钟；每次读写访问会更新活跃时间；运行中的项目不会在 TTL 清理。使用 `.tmp/suixin-data` 而非系统临时目录，以便本地演示与检查；可用 `SUIXIN_DATA_DIR` 改到任意本地临时目录。
12. 路径与 Windows 兼容：内部 ID 采用 20 位随机短 ID，避免 FFmpeg 4.1 在 Windows 上受 260 字符路径限制；测试覆盖了含空格/中文的数据目录与上传名。若把 `SUIXIN_DATA_DIR` 指到很深的目录并配合旧版 FFmpeg，仍建议保持路径较短。
13. ZIP 只含成功产物文件，不含额外 manifest；「部分完成」通过 UI 标签、ZIP 文件名后缀、`X-Delivery-Status: partial` 响应头三处明确标注；ZIP 文件名后缀为 `_全部完成.zip` / `_部分完成.zip`。ZIP 使用流式压缩，单文件下载使用 `Content-Disposition` 的 UTF-8 文件名（`filename*`）并保留可读中文名。
14. 未实现且明确排除：自动场景检测、自动亮点、转写/字幕/烧录、片头片尾、水印、多区间合并、降噪、登录/账户/团队、数据库历史、跨刷新/跨设备恢复、取消/暂停/断点续传、数据库/Redis/云端转码/付费第三方 API。
15. 依赖许可提示：包内置 FFmpeg 构建启用 GPL 组件（含 libx264 等）；若再分发其二进制，请自行遵循对应第三方许可。本项目仅用于本地演示与作品集。

---

## 不超过 60 秒的演示脚本

准备：运行 `npm start`（或 `npm run dev`）打开页面；备好 [`examples/demo.mp4`](examples/demo.mp4)（15 秒、1280×720、H.264/AAC 测试图样素材，可由 `npm run demo:generate` 重新生成）。

| 时间 | 操作与讲述 |
| --- | --- |
| 0–5 秒 | 打开空工作台。「网页随心不做 AI 自动剪辑，它是一条浏览器里的节点式视频批量流水线：我决定剪哪里，系统把整批处理变得可见、可控、可交付。」 |
| 5–12 秒 | 在右侧拖入 `examples/demo.mp4`（可先命名为「演示 素材.mp4」）。真实元数据、可播放预览和 12 张缩略图出现；点「解析与预览」指出 1280×720 / 30 fps / H.264 / AAC。 |
| 12–23 秒 | 点「标记片段」。用缩略图/刻度移动播放头，点「添加片段」并输入时间，建立三个区间：临海开场 0.5–4.3、街角漫步 5.0–8.8、落日收尾 9.5–13.5。指向颜色块、缩略图和具体区间名称：「每个色块就是一个独立片段。」 |
| 23–31 秒 | 在左侧添加「输出规格」→ 选 720p、4 Mbps、MP4；添加「提取音频」→ 保持「保留视频并额外提取音频 / MP3 192kbps」。指出画布 6 个节点和固定顺序连线。 |
| 31–39 秒 | 点右上「运行」。「运行中 x/3」式状态与真实进度出现：前两个片段处理中、第三个排队；对应任务阶段的连线流动，节点上的百分比来自 FFmpeg `out_time_us`。 |
| 39–49 秒 | 全部完成 3/3，交付 6 个产物。依次点开视频播放/音频试听；指出文件名 `演示 素材_01_临海开场_video.mp4`、各产物的 ffprobe 校验与类型/大小。 |
| 49–56 秒 | 点「下载全部成功产物」，展示真实 ZIP；单文件走各自「下载」。若时间允许，展示重试说明：测试替身下第 2 段失败后整体「部分完成」，ZIP 只含 2 个成功产物，点「重试」只重跑第 2 段。 |
| 56–60 秒 | 把任一区间或参数改一下，顶部立刻变「结果已过期」，旧结果只进「上次结果（已过期）」；再点运行得到新一轮并替换主导出。收尾：「区间由人决定，其余交给这条可观察、可重试的流水线。」 |

如果面试官要求现场看失败重试：失败注入只在 E2E 专用测试 harness 中提供（`tests/e2e/failure-retry.spec.ts` / `npm run test:e2e`）；不要在生产服务上伪造失败。演示时间总长可控制在约 58 秒。

---

## 目录速览

```
web-suixin/
├─ src/                     React 前端（画布、时间轴、交付台、检查器）
├─ server/                  Fastify API、项目状态/调度、FFmpeg 执行、链接安全、测试 harness
├─ shared/                  前后端共享类型、状态文案、格式与输出尺寸估算
├─ tests/unit/              53 个单元测试
├─ tests/integration/       15 个真实 FFmpeg/API 集成测试
├─ tests/e2e/               6 条 Playwright 流程
├─ examples/demo.mp4        演示源素材（由真实 FFmpeg 生成的测试图样，非处理结果）
├─ docs/screenshots/        README 截图（真实界面截取）
├─ scripts/generate-demo.ts 重新生成 examples/demo.mp4
├─ dist/                    npm run build 产物（server + web），npm start 使用
└─ README.md
```

默认仅本机演示：服务默认监听 `127.0.0.1`。若改 `HOST=0.0.0.0`，请自行加一层可信网络边界；本项目没有登录与鉴权，不应直接暴露到公网。
