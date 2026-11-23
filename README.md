# QQ 机器人通道 · DeepSeek Harness

一个 Web profile bundle 可托管多个 QQ 机器人。每个账号使用独立 Node 网关进程，DSH 提供会话、工作区和模型目录。支持群聊、私聊、附件收发、成员或群模型选择、排队及重启恢复。任务结束后发送结果，`/status` 或 `/进度` 可查询执行状态。

## 在线安装

本版本针对 DSH 0.2.2-rc.1 的会话与工作区接口。需要 Node.js 22.19 或更新版本。

```sh
dsh plugin --profile web add --ignore-scripts https://raw.githubusercontent.com/compilink/dsh-qq-channel-plugin/v0.1.0/releases/dsh-bundle-qq-channel-0.1.0.tgz
```

重启 Web 服务或应用插件更新。发布包包含网关及运行依赖。DSH 加载包后扫描实例目录，默认每 10 秒发现新增实例。全新安装在本机完成账号配置后才启动网关。

## 现有实例

默认数据根目录为 `$DSH_HOME/plugins/qqbot`，未设置 `DSH_HOME` 时使用 `~/.dsh/plugins/qqbot`。主实例直接使用该目录，每个附加实例使用其 `instances/<name>` 子目录。每个实例保留自己的 `channel-config.json`、`credentials.json`、`control-token`、群配对、收件箱、队列、成员模型和投递记录。工作区由实例配置中的 `cwd` 指定。升级、卸载、重装都将数据留在这些目录。

从原本机版迁移前确认两个机器人都空闲，备份 Web profile、实例数据与 Compose 配置。停止旧容器并关闭旧容器的自动启动，同时移除 profile 中原有的 `session-control.mjs` 插件挂载。每个 QQ 账号应只有一个网关进程。启用线上包后核对两个实例的连接时间及状态。恢复旧部署时先停用此包，再恢复旧挂载并启动原网关。

## 配置新账号

在运行 DSH 的同一环境内执行初始化命令。准备仅本机用户可读取的 JSON 文件，提供腾讯 QQ 机器人开放平台发放的 `appId`、`appSecret` 两个字符串字段。选择该机器人实际启用的群或私聊范围。QQ 中被允许发起任务的用户将可以使用该 DSH 预设所允许的模型和工具。

以下命令使用 Docker 版 DSH 的标准预设路径。将群 ID、受保护的凭据路径和工作区替换为自己的值。每个实例使用独立工作区和一个空闲的本地控制端口。初始化器记录预设文件 SHA-256，在运行期间校验预设内容。后续更改预设时，应核对内容后更新该实例的 `presetSha256`。

```sh
pkg="$DSH_HOME/profiles/web/node_modules/dsh-bundle-qq-channel"
node "$pkg/setup.mjs" --instance team --port 3093 \
  --workspace "$DSH_HOME/workspace/qq-team" \
  --preset standard --preset-file /opt/dsh/packages/bundle/web-app/presets/standard.patch.yml \
  --group YOUR_GROUP_ID --credentials-stdin < /path/to/private-qq-credentials.json
node "$pkg/status.mjs"
```

省略 `--instance` 可配置主实例。可重复传入 `--group`；`--private` 允许该账号接收私聊。使用 `--help` 查看选项。初始化器只创建缺少的文件，保留已有设置和凭据。要启用群共享会话，将相应实例配置中的 `groupSessionMode` 设为 `group`。已有实例的设置更改在 DSH 下次加载插件时生效。

`status.mjs` 只显示实例目录、上次连接状态及其时间、活动或排队数量。判断是否在线时应同时核对时间是否持续更新。Cordis 插件配置可指定绝对路径 `dataRoot`、扫描周期 `scanIntervalMs` 和网关退出后的初始重试时间 `restartDelayMs`。网关断线时执行原有重连和退避策略；DSH 卸载插件会停止子进程并关闭回环控制端口。插件在 `apply-updates/check-idle` 事件中报告收发活动、待处理队列以及暂时无法确认的状态。

## 验证与打包

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts --pack-destination releases
```

测试使用合成 QQ 身份、独立工作区和回环连接，覆盖群聊与私聊路由、会话归属、模型切换、附件、队列、进程重启、双实例独立状态，以及卸载后释放控制端口。安装包按 `package.json` 文件清单生成。第三方依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
