# dsh-imagegen-video 分析与 Cinlan Studio 视频工作区产品化方案

> 分析对象： 
> 目标：不保留该开源项目的代码与内容，把其「理念与功能清单」提炼后，在 cinlan-studio 内自研实现一个独立的视频创作产品。

---

## 1. 原项目定位与架构

`dsh-imagegen-video` 是 **DeepSeek Harness（dsh）生态的插件**（fork 自 `dickpy/dsh-imagegen`，补全视频管线），不是一个独立产品：

- 依赖 dsh 宿主的 cordis 插件框架、设置存储、web UI 槽位（`dsh.client.inject` 注入 8 个宿主包）。
- 后端通过宿主注册 `/api/dsh-imagegen/*` REST 路由；数据落盘到 `~/.dsh/dsh-imagegen/`。
- 前端是一套挂载进 dsh 对话侧栏的 React 面板 + 无限画布，CSS 全部用 module.css。
- 唯一运行时外部依赖：`lucide-react`；视频合成依赖本机 ffmpeg。

**结论：代码层面没有任何可以直接搬进 cinlan-studio 的东西**（宿主框架、路由、存储、UI 体系完全不同），但有大量值得吸收的「产品设计决策」。本项目价值在**功能定义与交互设计**，不在实现。

## 2. 功能清单拆解（按价值分层）

### 2.1 视频生成核心（高价值，建议全部吸收）

- **四种生成模式**：文生视频（T2V）、图生视频（I2V 单参考图）、首尾帧插值（first/last frame）、多参考图（风格/主体参考）。
- **异步 submit/poll/download 三段管线**：宿主提交任务 → 按协议族轮询 → 完成后视频文件落盘进历史；关页面任务仍在跑。
- **协议族适配层**：按模型 ID 前缀识别协议族（Agnes `/v1/videos`、火山方舟 Seedance `/contents/generations/tasks`、Grok `/videos/generations`、智萌 Wan 等），每族独立的请求整形、轮询端点、结果字段（`metadata.url` / `content.video_url` / `video.url`）。
- **参数收敛**：比例/分辨率/时长按模型协议族收敛（例如某渠道只接受 16:9/9:16/1:1），提交前拦截非法组合。
- **视频与图片渠道解耦**：视频模型目录独立于图片模型目录配置。

### 2.2 导演规划层（高价值，差异化卖点）

提交渲染前先跑一轮推理（`video-director.ts`）：

- 把一句话拆成「镜头、动作、运镜、时长、风格」，生成多镜头提示词（结构参照 Wan 2.2 `--use_prompt_extend` 的电影语言）。
- **只收窄不放宽**：规划提出的时长/画幅/分辨率永远不会超过用户自选值，再按协议族收敛一次。
- **可预览不烧钱**：`POST /video/plan` 只跑规划不渲染；确认后提交沿用同一份计划，不重复调用对话模型。
- **降级有据**：对话模型失败/超时/非法 JSON → 自动改本地规则规划，并在任务与历史上标明降级来源。
- **输入校验前置**：空描述、超 4000 字符直接拒绝，不提交上游。
- 规划模型复用「提示词增强模型」配置，不需要单独密钥。

### 2.3 画布与节点工作流（中高价值，交互重，建议分阶段）

- 无限画布节点图：图片、文本、视频、生成配置、文件、分镜六类节点，连线传递上下文。
- **分镜节点**：一节点一列镜头，每镜一条提示词+时长；「每镜独立」批量提交 或 「接上一镜尾帧」串行跑；产物是普通视频节点；自带「拼接全部镜头」。
- **取尾帧续拍**：已完成片段一键取最后一帧 → 落成图片节点 + 预接好视频配置节点。
- **身份锚定**：图片节点「钉为身份参考」（角色/物品/风格），后续每次生成自动带参考图并在提示词里标注「谁是第几张」；定义存在节点上，重拍即换脸。
- **图级工作流执行器**：按依赖序遍历整张连通图执行。
- 图片节点本地能力：标注框+提示卡、本地去背景、AI 图层拆分、海报编辑（Canvas 2D 文字/Logo 叠加，零模型消耗）。

### 2.4 片段拼接与时间线（高价值，本地能力）

- **画布框选拼接**：选 ≥2 段视频 → 按画布阅读顺序（从上到下、从左到右）编号 ①②③ → 确认卡列明顺序 → 本机 ffmpeg 合成 MP4。
- **时间线**：胶片按钮把选中成片排成一条 → 重排、逐段入点/出点、接缝转场（硬切/叠化/淡入淡出+时长）、整体关声音。
- **输出规格统一**：1280×720 / 30fps / H.264+AAC；不同尺寸帧率等比缩放补边不变形。
- **可靠语义**：缺段整次失败并指明第几段；ffmpeg 按 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`/usr/bin` 顺序探测，找不到时按钮明确说明而非静默失败。
- 拼接产物是普通视频历史记录，可播放/收藏/再拼接。

### 2.5 外围能力（中低价值，可选）

- **代码生成路径**：对话模型输出 JS 绘图程序 → `node:vm` 沙箱逐帧执行 → ffmpeg 编码；零模型额度消耗，产物与模型产物同权（同历史、同拼接、同时间线）。
- **电商套图模式**：商品主体+风格参考 → 预览套图计划 → 逐张调提示词 → 批量生成。
- **提示词模板库**：8 个来源 3000+ 条，可搜索/筛选/收藏/带入；右抽屉可调宽，最近 24 条一键复用。
- **多模型对比**：同一提示词投多模型并列查看。
- **内置技能**：文本润色、图片描述、内容抽取、图片转可编辑 PPT（聊天模型理解版式 → 本地生成原生文字+矢量形状 PPTX）；外部技能可从 URL/压缩包安装，重任务跑无头 Agent（有本机文件读写+命令执行能力，安全边界见 `docs/skill-config.md`）。
- **诊断日志**：内存环形缓冲 200 条、重启即清、不写盘；Bearer/query key/base64 全脱敏；视频提交/轮询/下载三腿各自标记。
- **回收站**：删除进回收站保留 30 天，可逐条还原或清空才真正删盘。

## 3. cinlan-studio 现状对照

| 维度 | cinlan-studio 现有 | dsh 插件有、我们没有 |
| --- | --- | --- |
| 视频生成 | `POST /api/v1/generate/video` + Creative Worker 异步任务，Sora/Grok 内建能力表 | 首尾帧、多参考模式；多协议族适配（方舟/Grok/Agnes/Wan） |
| 能力驱动 | `lib/video-capabilities.ts` 已有时长/比例/参考图能力模型 | 协议族收敛、按模型过滤可用模式 |
| 任务可靠性 | PostgreSQL lease 队列、刷新恢复、事件持久化 — **比插件更强** | — |
| 导演规划 | 有 `planner.ts`（结构化 creative planner） | 镜头级拆分、计划预览、降级标记、只收窄语义 |
| 画布/分镜/时间线 | 无 | 全部是空白 — 最大增量 |
| 拼接合成 | 无 | ffmpeg 链路 + 转场 + 统一输出规格 |
| 账号/安全 | Sub2API owner 隔离、凭据 broker、AES-GCM cookie — **比插件强** | — |
| 资产 | `assets.ts` + `.thumbnails` WebP 缓存 + ETag | 视频 Range 播放、回收站 |

**我们的优势**（不需要学插件）：多用户 owner 隔离、PG 任务队列、凭据不出服务端、已有 planner 与 worker 骨架。

## 4. 法律与边界

- 许可证 Apache-2.0 + `NOTICE` + `THIRD_PARTY_NOTICES.md`（fork 链 `dickpy/dsh-imagegen` → 本仓）。允许商用与修改，但 YG 要求**不保留其内容**——按 clean-room 处理：本文档只描述行为契约，实现代码、文案、UI、提示词模板库数据**一律自写**。
- 不复制：源码、locale 文案、模板库条目、赞助商名单、协议族请求整形代码。
- 可参考：行为语义（只收窄、降级标记、编号顺序规则、统一输出规格、失败语义）——这些是**设计思想**，不受版权保护，但建议措辞与实现都重写。

## 5. 产品化集成方案（cinlan-studio 内新建「视频工作区」）

### 5.1 目标形态

在现有三栏工作台旁新增独立视频创作面（不动现有图片/文字面），复用 Creative Core：

```
Browser (video workspace surface)
  -> /api/v1/creative/jobs (kind=video.*)        ← 复用现有任务系统
  -> /api/v1/studio/timeline|storyboard|compose  ← 新增 BFF 路由
  -> Creative Worker
       -> director (规划, 复用 planner.ts 骨架)
       -> protocol adapter (协议族, 新写)
       -> composer (ffmpeg, 新写, Worker 侧)
  -> PostgreSQL (jobs/events/assets + 新表)
  -> CREATIVE_ASSET_STORAGE_DIR/videos/ + .thumbnails
```

### 5.2 分期实施

**P0 — 视频管线增强（纯后端，无画布）**

- `kind=video.generate` 支持四种模式：t2v / i2v / first_last_frame / multi_reference，按 `VideoModelCapabilities` 扩展 `required_inputs` 语义（`first_frame`/`last_frame`/`reference_images`）。
- 协议族适配层：`lib/server/creative/video-adapter.ts`（新写），把 sora/grok/seedance 等提交-轮询-下载整形收敛成统一接口 `submit() / poll() / fetchResult()`。
- 导演规划：`creative-planner` 增加 `video_director` 阶段——镜头拆分（shot/motion/camera/duration/style）、参数只收窄、`POST /api/v1/creative/video/plan` 预览端点、对话模型失败降级到本地规则并记录 `plan_source`。
- 视频资产 Range 播放（`assets.ts` 扩展 `Accept-Ranges`，已有流式基础）。

**P1 — 分镜与时间线（BFF + Worker）**

- 分镜任务 `kind=video.storyboard`：镜头列表一次入队，支持 `independent` / `chain_last_frame` 两种执行策略；每镜产出普通视频资产。
- 拼接任务 `kind=video.compose`：有序 clip 列表 + 每段 in/out + 接缝转场（cut/dissolve/fade + duration）+ 音轨开关 → Worker 侧 ffmpeg（`ffmpeg -filter_complex` xfade/acrossfade），统一 1280×720/30fps/H.264+AAC。
- ffmpeg 探测：Worker 启动时按 PATH 与常见安装目录探测，能力写入 `GET /api/v1/creative/config`，前端据此前置置灰并给原因。
- 前端：分镜编辑面板（镜头列表表单）+ 时间线面板（顺序、入出点、转场选择）——基于现有 `generation-surface` 扩展，不引入画布。

**P2 — 画布工作区（可选，工作量大）**

- 无限画布节点图（图片/文本/视频/配置/分镜节点、连线传上下文、图级执行器）。建议用 `reactflow` 类库自研而非移植其 CanvasWorkspace（它是 dsh UI 槽位紧耦合实现）。
- 身份锚定、取尾帧续拍、海报编辑器（纯前端 Canvas 2D）。

**P3 — 外围（按需）**

- 提示词模板库（自建条目，不搬数据）、多模型对比、回收站（软删除 `deleted_at` + 30 天清理任务）、诊断日志面板（复用 job events，不落盘）。

### 5.3 数据模型增量（PostgreSQL）

```sql
-- jobs 扩展：kind ∈ video.generate | video.storyboard | video.compose
-- 新表
creative_storyboards (job_id, shots jsonb, strategy text)
creative_compositions (job_id, clips jsonb, transitions jsonb, audio text)
creative_director_plans (job_id, plan jsonb, plan_source text, prompt_final text)
assets 增加 duration_seconds, frame_rate, width, height, renderer
```

复用：`jobs`/`job_events`/`assets`/`provider_credentials`/缩略图管线，owner 隔离天然生效。

### 5.4 关键设计决策（吸收其语义，重写实现）

1. **只收窄不放宽**：规划与协议族收敛都只能收紧用户参数，永不放大。
2. **所见即所提**：计划预览确认后原样提交，不二次调用模型。
3. **降级显式标记**：`plan_source: chat_model | local_rules` 写进任务与历史。
4. **失败显式**：缺段拼接整单失败并指名序号；ffmpeg 缺失前置提示；错误码直接上节点/面板。
5. **产物同权**：拼接/代码路径产物是普通视频资产，可再进时间线。
6. **本地优先**：拼接、时间线、海报编辑零模型消耗。

### 5.5 风险与建议

- **最大工作量在 P2 画布**；若目标是「先把视频能力补齐」，P0+P1 已覆盖其 80% 实用价值。
- ffmpeg 部署：生产 Linux 容器镜像需内置 ffmpeg（standalone 打包脚本 `scripts/package-release.mjs` 同步处理）。
- 多协议族适配是长尾工程：先内置 sora/grok/seedance 三族，其余按「通用 submit/poll」模板 + 能力配置兜底。
- Worker 轮询视频任务时注意退避，避免对上游打密集请求（原插件也强调「不要紧凑轮询」）。
- 模板库/技能系统等纯数据与生态功能**整体放弃**，不搬数据。

## 6. 结论

- **值得吸收**：导演规划语义、四种生成模式 + 协议族收敛、分镜两种执行策略、时间线/转场/统一输出规格、降级与失败显式语义、ffmpeg 本地链路。
- **不需要**：dsh 宿主依赖、cordis 框架、UI 槽位、渠道配置体系（我们用 Sub2API 凭据 broker 替代且更强）、技能系统、模板库数据。
- **落地路径**：P0（管线增强）→ P1（分镜+时间线+拼接）→ P2（画布，可选）→ P3（外围）。所有代码在 cinlan-studio 的 Creative Core 体系内自研，产出即独立产品能力，无插件宿主依赖。
