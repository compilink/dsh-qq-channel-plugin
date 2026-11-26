# QQ 机器人通道 · DeepSeek Harness

把 QQ 群聊和私聊接入 DeepSeek Harness（DSH）。用户可以在获准的群里 @机器人，或在已启用的私聊里提交任务、选择模型、上传附件并收取结果文件。同一个 DSH profile 可托管多个机器人，每个账号使用独立的 Node 网关进程和数据目录，DSH 提供会话、工作区和模型目录。

## 在线安装

版本 `v0.1.1` 面向 DSH Web 与官方 macOS 桌面客户端的共享设置界面，要求 Node.js 22.19 或更高版本。安装包已包含 QQ 网关及运行依赖。下载与校验文件见 [v0.1.1 Release](https://github.com/compilink/dsh-qq-channel-plugin/releases/tag/v0.1.1)。

```sh
dsh plugin --profile web add --ignore-scripts https://github.com/compilink/dsh-qq-channel-plugin/releases/download/v0.1.1/dsh-bundle-qq-channel.tgz
```

重启 Web 服务或应用插件更新。DSH 加载插件后会扫描实例目录，默认每 10 秒发现新实例。新安装请先配置一个机器人。已有旧版独立网关的部署请先阅读下方迁移步骤，确保同一账号只有一个网关。

在官方 macOS 客户端的「插件 → 添加插件」粘贴同一发行包地址，安装到桌面 profile 后在该应用启用。请勿让桌面和 Docker 同时连接同一个 QQ 账号。

## 配置新账号

在「设置 → QQ 机器人通道」查看已有实例的连接报告、工作区、会话预设和队列。点「添加机器人」，输入新实例名称、AppID 和 AppSecret，选择已安装的内置预设，指定允许的群或启用私聊。「保存并连接」会创建独立的实例目录和工作区，并从本机可用端口中选取一个供网关使用。已有实例和凭据保持原样，面板不回显已保存的密钥。自定义工作区、预设文件和控制端口可用下方命令指定。

在运行 DSH 的同一环境内执行初始化命令。准备仅本机用户可读取的 JSON 文件，提供腾讯 QQ 机器人开放平台发放的 `appId`、`appSecret` 两个字符串字段。选择该机器人实际启用的群或私聊范围。QQ 中被允许发起任务的用户将可以使用该 DSH 预设所允许的模型和工具。

以下命令使用 Docker 版 DSH 的标准预设路径。将群 ID、受保护的凭据路径和工作区替换为自己的值。每个实例使用独立工作区和一个空闲的本地控制端口。初始化器记录预设文件 SHA-256，在运行期间校验预设内容。后续更改预设时，应核对内容后更新该实例的 `presetSha256`。

```sh
dsh_dir="${DSH_HOME:-$HOME/.dsh}"
pkg="$dsh_dir/profiles/web/node_modules/dsh-bundle-qq-channel"
node "$pkg/setup.mjs" --instance team --port 3093 \
  --workspace "$dsh_dir/workspace/qq-team" \
  --preset standard --preset-file /opt/dsh/packages/bundle/web-app/presets/standard.patch.yml \
  --group YOUR_GROUP_ID --credentials-stdin < /path/to/private-qq-credentials.json
node "$pkg/status.mjs"
```

省略 `--instance` 可配置主实例。每个 `--group` 接受一个 QQ 机器人事件中的群 `groupOpenid`，多个群可重复传入。添加 `--private` 可接收私聊。用 `node "$pkg/setup.mjs" --help` 查看选项。初始化器只创建缺少的文件。已有实例的配置更改在 DSH 下次加载插件时生效。

## 在 QQ 中使用

在允许的群里 @机器人 后发送任务或命令。启用私聊后也可直接发送。任务结束时，机器人发回文字和生成的文件。单独上传文件收到回执后，可由同一账号再发处理要求。

| 在会话中发送 | 作用 |
| --- | --- |
| `/status` 或 `/进度` | 查询当前任务进度和队列。 |
| `/model` | 查看当前会话使用的模型和可选模型列表。 |
| `/model <提供方> <模型ID>` | 为当前会话切换模型。如果模型 ID 唯一，也可省略提供方。 |
| `/effort`、`/effort <等级>` | 查看或调整当前模型支持的推理强度。 |
| `/files` | 补发本次已生成、尚待投递的文件。 |

默认配置按群成员分别建立会话。需要全群共享时，将实例的 `groupSessionMode` 设为 `group`，群成员将共享上下文和该会话的模型选择。私聊按机器人与发送者分别建立会话。群共享或开启私聊的实例使用持久队列，重启后继续处理已排队消息。中断前正在准备或执行的任务会标为待核对，可通过 `/status` 和 DSH 历史确认结果。

## 数据与迁移

主实例数据位于 `$DSH_HOME/plugins/qqbot`，未设置 `DSH_HOME` 时为 `~/.dsh/plugins/qqbot`。附加实例各自使用 `instances/<name>` 子目录。实例配置（`channel-config.json`）、凭据（`credentials.json`、`control-token`）、群配对、收件箱、队列、模型选择和投递记录都保存在实例目录中。工作区由配置中的 `cwd` 指定。这些目录独立于插件安装目录，升级、卸载或重装插件时可复用。

从独立网关迁移时，先确认各机器人空闲，备份 Web profile、实例数据、工作区与 Compose 配置。停用旧网关的自动启动并停止旧网关，同时撤下 Web profile 中已有的 `session-control.mjs` 挂载。加载线上包后运行 `node "$pkg/status.mjs"`，核对每个实例的连接状态和更新时间。需要恢复旧部署时，先停用此包，再恢复旧挂载并启动原网关。

设置非默认实例根目录时，将 Cordis 插件的 `dataRoot` 设为绝对路径，初始化时使用 `--root`，查询时运行 `node "$pkg/status.mjs" /path/to/qqbot`。扫描周期由 `scanIntervalMs` 控制，网关退出后首次重试的间隔由 `restartDelayMs` 控制。网关断线后按退避策略重连。DSH 卸载插件时会停止子进程并关闭回环控制端口。插件通过 `apply-updates/check-idle` 报告收发、排队和暂时无法确认的状态。

## 验证与打包

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts --dry-run
```

测试使用合成 QQ 身份、独立工作区和回环连接，覆盖群聊与私聊路由、会话归属、模型切换、附件、队列、进程重启、双实例独立状态，以及卸载后释放控制端口。安装包按 `package.json` 文件清单生成。第三方依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
