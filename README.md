# 备份管理 · @local/backup-manager

DeepSeek Harness（DSH）的源码/数据备份与 WebDAV 文件管理插件。

- 侧边栏「备份管理」页面：配置 WebDAV 连接、一键备份本地目录、浏览/上传/下载/删除/新建远端目录、查看任务进度与历史。
- Agent 工具 `backup_manager`：与页面共用同一套后端、设置、凭据与历史。
- 配套技能 `backup-manager`（`SKILL.md`）：告诉模型何时以及如何调用这些工具。

## 功能

| 能力 | 说明 |
| --- | --- |
| 归档 | 纯 Node 实现的 tar.gz（ustar + PAX），支持中文/超长路径，流式读写，不依赖系统 `tar` |
| 上传 | WebDAV PUT 流式上传；自动逐级 MKCOL 建目录 |
| 备份 | 归档 → 上传 → 保留最近 N 份 → 删除本地临时文件，全程进度与阶段回报 |
| 恢复 | 流式下载 → 校验 → 解压到指定目录，默认拒绝对非空目录覆盖 |
| 文件管理 | 浏览远端、新建文件夹、上传小文件、下载、删除（二次确认） |
| 远程浏览 | PROPFIND Depth:1，中文路径正确编解码 |
| 连接设置 | URL / 用户名 / 密码 / 初始路径 / 信任自签 HTTPS 证书 / 测试连接 |
| 凭据 | 密码存入 DSH 凭据库，不写入设置文件、不回显 |
| 保存任务 | 通过页面或工具保存备份任务（来源、排除、远端目录、保留份数） |
| 文件变更自动备份 | 保存任务可开启「按文件变更防抖自动备份」，仅在 DSH 运行时生效，不是操作系统计划任务；不启动初始全量备份 |

## WebDAV 服务

连接地址、用户名、密码、初始路径由使用者在侧边栏页面或工具里配置。默认初始路径为 `dsh-backups`，可指向任意兼容 WebDAV 的服务。

后端单元测试覆盖归档往返、路径拼接与解析、文件名保留策略以及引擎和监视器状态；与 WebDAV 的互操作性取决于服务端实现。`test` 仅做连通性探测，不验证 MOVE、HEAD、OPTIONS 或分片上传；请在实际环境中自行确认。

## 开发与测试

使用 Node.js 运行语法检查与单元测试（不依赖真实 WebDAV 或本机设置）：

```sh
npm run check
npm test
```

## 目录结构

```
backup-manager/
├─ package.json        插件清单与 DSH bundle/client 声明
├─ cordis.patch.yml    Host 行插入
├─ index.js            入口 shim
├─ host.js             Cordis 插件：HTTP 路由 + backup_manager 工具
├─ engine.js           设置、凭据、任务、定时器
├─ watch.js            文件变更监听与防抖
├─ archive.js          tar.gz 打包/解包（纯 Node）
├─ webdav.js           WebDAV 客户端（纯 Node）
├─ client.js           浏览器侧栏页面
├─ SKILL.md            Agent 技能说明
├─ locale/             中英文元数据
├─ icon.svg            原始图标
└─ tests/              node:test 单测
```

## 工具参数（`backup_manager`）

`action` 必填，其余按需：

| 参数 | 适用 action | 说明 |
| --- | --- | --- |
| `jobId` | backup / cancel / settings | 备份任务 ID；settings 更新保存任务时指定目标 |
| `name` | backup / upload / settings | 任务名称或上传文件名；settings 保存任务时作为显示名称 |
| `sources` | backup / settings | 要备份的本地目录数组；settings 保存任务时为非空字符串数组 |
| `excludes` | backup / settings | 排除规则字符串数组，如 `["node_modules","build","*.log"]` |
| `remoteDir` | backup / settings | 远端子目录（相对初始路径） |
| `keep` | backup / settings | 远端保留最近几份（1–365） |
| `enabled` | settings | 保存任务是否启用，默认 `true` |
| `watchEnabled` | settings | 是否开启文件变更防抖自动备份，默认 `false`；仅在 DSH 运行时生效 |
| `debounceSeconds` | settings | 文件变更防抖秒数，1–3600，默认 60 |
| `remotePath` | restore / download / delete_remote | 远端文件完整相对路径 |
| `targetDir` | restore | 恢复到的本地绝对目录 |
| `overwrite` | restore | 是否允许覆盖非空目录 |
| `path` | list_remote / upload / delete_remote / mkdir | 远端目录或文件路径 |
| `dir` | delete_remote | 设为 true 时整目录删除 |
| `url` / `username` / `password` / `basePath` / `trustAllCerts` | settings | 更新 WebDAV 连接；密码只进凭据库、不回显 |
| `dataBase64` | upload | 上传文件的 Base64 内容（必填，≤64 MiB） |
| `wait` | backup / restore | 是否等待任务结束，默认 `true` |

`settings` 的两种用法：

1. 只传连接字段（如 `url`、`username`、`password`、`basePath`、`trustAllCerts`）：更新连接设置并返回脱敏设置（密码只返回 `configured`）。
2. 传 `sources` 或已有 `jobId`，并可传 `name`、`excludes`、`remoteDir`、`keep`、`enabled`、`watchEnabled`、`debounceSeconds`：新增或更新一个保存任务；未传字段保留，其他任务不变。仅传 `watchEnabled` / `debounceSeconds` / `enabled` 而没有 `sources` 或有效 `jobId` 会报错，不会悄悄忽略。

`status` 返回：`connection`（仅 `configured`）、`watchers`（各任务监视状态）、`configuredJobs`（保存任务的完整安全配置，不含密码）、`recent` / `jobs`（最近运行记录）、`active`（当前活动任务）。不返回密码或掩码串。

## 安装

在 DSH 的「插件」页面点「添加插件」，选择本目录；或用 `plugin_manager` 的 `install_bundle`（target 为绝对目录）。

## 许可

MIT
