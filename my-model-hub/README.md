# 我的模型中心（dsh-my-model-hub）

一个给 [DeepSeek Harness（dsh）](https://github.com/deepseek-ai/deepseek-harness) 用的插件：把免费模型、你自己的 API Key 渠道、备用模型链和本机 OpenAI 兼容接口集中到一个设置页里。

- 零运行时依赖、无需编译，Node.js 直接运行；
- API Key 只存在本机，页面永远不回显原文；
- 本机接口只监听 `127.0.0.1`，默认关闭，独立密钥，可随时轮换；
- 用量日志只记模型、耗时、Token 和成败，不记提问与回答。

> 免费模型来自第三方公共网关，是否可用取决于你的网络出口和上游政策；**能列出模型不等于能成功对话**。提示词可能被上游记录，不要用于敏感内容。

## 安装

### 方法一：双击脚本（最简单）

1. 解压 `我的模型中心-DSH插件-v0.1.0.zip`；
2. 确认电脑已装 Node.js 22.19 或更高版本（没有就去 https://nodejs.org/ 下载 LTS 版）；
3. Windows 双击 `安装插件-Windows.cmd`；macOS / Linux 在终端里运行 `./安装插件-macOS-Linux.sh`；
4. 重启一次 dsh。

脚本实际执行的是：

```bash
dsh plugin --profile web add /解压后的目录/dsh-my-model-hub
```

如果本机没有 `dsh` 命令，脚本会退回 `npx --yes @deepseek-ai/dsh`。

### 方法二：命令行

```bash
dsh plugin --profile web add /绝对路径/dsh-my-model-hub
```

`--profile` 换成你实际使用的配置名（桌面版请在桌面应用的插件管理器里安装）。

### 方法三：手工配置

把插件目录放进 profile 的 `node_modules`，或在 `cordis.patch.yml` 里加入：

```yaml
- insert:
    - id: my-model-hub
      name: 'dsh-my-model-hub'
      config: {}
```

## 使用

启动 dsh 网页版，打开 **设置 → 我的模型中心**。

### 1. 免费模型

「模型」页点「刷新清单」。模型选择器里会出现「免费 ·」开头的条目。免费清单缓存 10 分钟；拉取失败时保留上一次的列表。

### 2. 自己的 API Key

「自有渠道」页填写：

- 渠道标识：小写字母/数字/`-`/`_`，例如 `myapi`；
- 接口地址：OpenAI 兼容的 base URL，例如 `https://api.example.com/v1`；
- API Key：只写不读。编辑时留空表示沿用已保存的密钥；
- 模型名称：多个用英文逗号分隔。

保存后点「测试」会请求上游的 `/models`，不产生生成费用。

### 3. 备用链

「备用链」页按顺序勾选至少两个模型。请求时从第一个开始，只有在**尚未输出任何正文或工具调用**时才自动切换到下一个；已经开始输出后失败会直接报错，避免 transcript 前后不一致。

### 4. 统计与日志

「统计与日志」页显示今日请求数、成功率、输入/输出 Token、平均耗时和按模型汇总。日志文件在数据目录的 `usage.jsonl`，可随时在页面清空。

### 5. 本机 OpenAI 兼容接口

「本机 API」页开启后，其它本机软件可以这样配置：

```text
base_url = http://127.0.0.1:18910/v1
api_key  = 在页面点「查看密钥」得到的 mmh_…
model    = kilo/<模型名> 或 <渠道>/<模型> 或 chain/<链id>
```

支持 `GET /v1/models`、`POST /v1/chat/completions`（流式与非流式）。不支持 Responses、Anthropic Messages、图片和 embeddings。

## 数据存在哪里

按以下顺序决定：

1. 启动参数 `--data-dir <目录>`；
2. 环境变量 `MY_MODEL_HUB_HOME`；
3. `$DSH_HOME/my-model-hub`；
4. `~/.my-model-hub`。

- `settings.json`：渠道、链、密钥，权限 `0600`，原子写入；
- `usage.jsonl`：用量日志，权限 `0600`。

配置文件损坏时插件会报错并保留原文件，不会自动覆盖。

## 诊断

```bash
node scripts/doctor.mjs            # 只看本地状态，不打印密钥
node scripts/doctor.mjs --online   # 顺便测试免费清单
npm test                           # 运行测试
```

## 常见问题

**模型选择器里看不到模型**
先在「模型」页点刷新；添加自有渠道后重新打开一次模型选择器。检查 dsh 日志里是否有 `my-model-hub` 相关警告。

**免费模型返回 403 / 地区不可用**
这是上游按地区限制，不是插件故障。改用自己的 API Key 渠道。

**429 / 超时**
免费池限流或网络不通。换一个免费模型，或把多个模型加入备用链。

**保存 Key 后页面显示「密钥已保存」，但请求 401**
Key 错误、过期，或接口地址不是 OpenAI 兼容的 base URL（通常应以 `/v1` 结尾）。点「测试」看具体 HTTP 状态。

**端口 18910 被占用**
本版本可在 `settings.json` 改 `gatewayPort`（1024–65535），改完重启 dsh。

**升级 dsh 后插件不出现**
宿主的插件 API 仍在快速变化。先运行 `node scripts/doctor.mjs`，再确认 dsh 版本；本版本在 dsh `0.2.0-rc.2` 与 `0.2.2-rc.5` 上做过真实界面验证。

## 首版边界

不支持：图片/文件输入、OpenAI Responses 与 Anthropic Messages 协议、账号登录/签到/积分、插件市场、应用内自动升级、局域网监听、token 压缩、视觉模型。

## 开发

```bash
npm run check   # 语法检查
npm test        # node:test
```

目录：

```text
index.js            插件入口：适配器、路由、定时刷新、网关生命周期
client.js           设置页（lazy-CJS，无构建步骤）
src/store.js        0600 配置存储、脱敏、网关密钥
src/openai.js       OpenAI 线协议与 harness 块/流转换
src/catalog.js      免费清单、渠道与链的目录
src/router.js       请求执行与未输出前的降级
src/adapter.js      dsh LLM 适配器
src/http.js         管理 API
src/trust.js        管理接口信任栅栏
src/logs.js         用量日志与汇总
src/gateway.js      本机 OpenAI 兼容网关
```

## 许可证

MIT。参考实现：[`Ebony-Vinyl/dsh-our-free-model`](https://github.com/Ebony-Vinyl/dsh-our-free-model)。本项目是独立的精简实现，不含原版的插件市场、签到、应用内升级等功能。
