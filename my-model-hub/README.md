# dsh-my-model-hub · 我的模型中心

一个零运行时依赖的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：
把免费模型、用户自有的 OpenAI 兼容渠道和备用链合并到同一个模型选择器，
附带用量统计和一个只监听回环地址的 OpenAI 兼容网关。

- **免费模型**：拉取公共网关的免费池，无需登录或 API Key。
- **自有渠道**：保存多个 OpenAI 兼容端点与密钥，密钥不回显。
- **备用链**：按顺序尝试多个模型，仅在尚未产出内容时降级。
- **统计**：按天聚合请求量、成功率、Token 与耗时。
- **本机 API**：默认关闭，`127.0.0.1` 回环监听，独立 `mmh_` 密钥。

---

## 安装

要求 Node.js **>= 22.19**（开发与验证使用 24.1）。

```bash
# 方式一：脚本（会自动寻找 dsh，找不到则用 npx）
node scripts/install.mjs

# 方式二：手动
dsh plugin --profile web add /绝对路径/dsh-my-model-hub
```

安装后重启 DSH，在 **设置 → 我的模型中心** 使用。

`cordis.patch.yml` 会把插件插入 profile；`package.json` 的 `dsh.client`
声明浏览器入口，`exports["./client"]` 指向手写的 lazy-CJS bundle。

---

## 工作原理

### 单一 provider route

插件只注册一个 provider：`my-model-hub`，所有模型 id 全限定：

| 形式 | 含义 |
| --- | --- |
| `kilo/<model>` | 免费池模型 |
| `<provider-id>/<model>` | 自有渠道 |
| `chain/<chain-id>` | 备用链 |

这样不会为每个渠道动态注册路由，也不会和用户已有的 provider 冲突。

### 适配器契约

`src/adapter.js` 实现 DSH 的 `LlmAdapter`：

- `providerInfo` / `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget`
- `listModels` / `resolveModel` / `prepareCall` / `stream`

模型元数据必须满足宿主校验：`context` 只接受 `{ contextWindow }`，
输出上限放在 `defaultMaxTokens`；`provider` 与 `id` 必须与请求一致。
校验失败时宿主会**隐藏整个 provider 分组**而不是报错，因此测试覆盖了这些约束。

### 线协议

`src/openai.js` 负责双向转换：

- 请求：system/user/assistant/tool 消息、工具声明、`max_tokens`、`temperature`、`stop`。
  - 不转发 `reasoning_content`，避免严格上游拒绝未知字段。
  - 丢弃孤儿 tool 结果。
- 响应：解析 SSE（CRLF、注释、`[DONE]`、跨 chunk 事件），输出
  `block-start` → `*-delta` → `block-end` → `usage` → `finish`。
  - 工具参数全程保持原始 JSON 字符串，块结束时才校验可解析。
  - `usage` 在 `finish` 之前，`finish` 之后不再产出。
- 错误：403/429/404/401 归类为 `REGION_BLOCKED` / `RATE_LIMITED` /
  `MODEL_UNAVAILABLE` / `AUTH_FAILED`，并抹除密钥与 URL 中的 key 参数。

### 降级语义

`src/router.js` 按候选顺序请求。只有在**尚未输出任何正文、推理或工具调用**时
才切换到下一个候选；一旦已经 emit，流中断会直接失败，避免拼接出断裂的回答。

### 配置与隐私

`src/store.js`：

- 数据目录：`--data-dir` > `MY_MODEL_HUB_HOME` > `DSH_HOME/my-model-hub` > `~/.my-model-hub`。
- `settings.json` 原子写入（临时文件 + rename），权限 `0600`；目录 `0700`。
- 损坏的 JSON 会报错并保留原文件，不会静默覆盖。
- `publicSettings()` 把每个 secret 字段替换为 `{ hasKey, keyHint }`。
- 空 `apiKey` 表示保留已保存的密钥；删除渠道会一并丢弃其密钥。

`src/logs.js` 只写入白名单字段（模型、成败、耗时、首字延迟、Token、错误码/短消息），
不保存提示词、回答或密钥。

### 管理 API

挂载在 `/api/my-model-hub`（prefix route）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 版本 |
| GET | `/summary` | 设置（脱敏）+ 模型 + 网关状态 |
| GET/POST | `/settings` | 读取/保存设置 |
| POST | `/refresh` | 强制刷新免费清单 |
| POST | `/providers/:id/test` | 用 `/models` 测试渠道连通性 |
| GET | `/logs` | 当日统计 |
| POST | `/logs/clear` | 清空日志（需 `confirm: true`） |
| GET | `/gateway/key` | 查看本机网关密钥 |
| POST | `/gateway/rotate-key` | 轮换密钥（需 `confirm: true`） |

**鉴权**：该前缀比内核 `/api` 更长，web server 最长前缀匹配会先命中插件，
因此插件自行执行准入判断：优先使用宿主 `connection.admit()`（旧版为
`requestRejection()`），宿主服务缺席时回退到结构栅栏——仅允许回环 Host、
拒绝 `Sec-Fetch-Site: cross-site`，并校验 `Origin`/`Referer` 与 `Host` 同源。
dsh 0.2.3+ 可在路由上声明 `auth: 'required'`，旧版会忽略该字段并由栅栏接管。

### 本机网关

`src/gateway.js`：

- 默认关闭；仅绑定 `127.0.0.1` 或 `::1`。
- 每个请求都要 `Authorization: Bearer mmh_…`，常量时间比较。
- 仅 `GET /v1/models` 与 `POST /v1/chat/completions`（流式与非流式）。
- 请求体上限 8 MiB；超限先排空连接再回 413，避免客户端收到 ECONNRESET。

---

## 开发

零运行时依赖，不需要 `npm install`。

```bash
npm test          # node --test test/*.test.js
npm run check     # 语法检查
node scripts/doctor.mjs --online
```

测试覆盖：存储与脱敏、线协议、目录、路由与降级、日志、适配器元数据、
管理 API、真实 HTTP 网关、信任栅栏、插件导出。

### 目录

```text
index.js              插件入口：注册适配器、定时刷新、挂载 API 与网关
client.js             浏览器设置页（lazy-CJS，无构建步骤）
src/store.js          设置持久化、密钥脱敏、网关密钥
src/openai.js         OpenAI ⇄ DSH 消息/流转换
src/catalog.js        免费清单、全限定模型、候选展开、渠道测试
src/router.js         请求执行与降级
src/adapter.js        DSH LlmAdapter
src/logs.js           用量日志与聚合
src/http.js           管理 API
src/gateway.js        本机 OpenAI 兼容网关
src/trust.js          管理接口准入栅栏
scripts/install.mjs   安装脚本
scripts/doctor.mjs    诊断脚本
test/                 node:test 测试
```

---

## 已验证的范围

- 72 项单元/集成测试通过。
- 在真实 `@deepseek-ai/dsh@0.2.2-rc.5` web profile 中挂载成功：
  设置页出现、免费清单从真实上游加载（13 个免费模型）、标签页与键盘操作正常、
  390px 窄屏无横向溢出、浏览器控制台无错误。
- 用本机 OpenAI 兼容模拟上游完成真实对话：模型选择器选中、消息发送、
  回答显示、Token 用量与统计落库。
- 管理接口未带会话时返回 401；带会话可正常读写。

免费模型的实际可用性取决于运行者的网络出口与地区。参考实现曾实测
`jev-1.13-free` 返回 403 `REGION_BLOCKED`；**能列出模型不等于能成功对话**。

---

## 首版明确不做

图片/文件输入、OpenAI Responses 与 Anthropic Messages 协议、账号登录/签到/积分、
插件市场、应用内自动升级、局域网中继、上下文压缩、GUI 内的模型探测注册。

---

## 许可证

MIT，见 [LICENSE](LICENSE)。
