---
name: backup-manager
description: 通过 @local/backup-manager 插件备份和恢复源码、数据与配置文件：把本地目录打包成 tar.gz 上传到 WebDAV，浏览、下载、上传、删除远端文件，把备份解压恢复到本机，并按份数保留最近 N 份。当用户要备份代码/项目/数据、上传文件到 WebDAV、查看或清理远端备份、从备份恢复文件时使用。Drive backups and WebDAV file management with the backup_manager DSH tools.
whenToUse: 用户说“备份一下 / 把项目备份到 WebDAV / 备份源码或数据 / 上传到 WebDAV / 看看远端有什么备份 / 下载那个压缩包 / 恢复备份 / 清理旧备份 / 列一下远程文件 / 改备份设置 / 取消备份”时。也适用于任何需要把本地目录归档上传到 WebDAV，或从 WebDAV 取回文件到本机的场景。
---

# 备份管理技能

当前会话装有 `backup_manager` 工具（由 `@local/backup-manager` 插件注册），**所有备份与 WebDAV 操作都通过它完成**，不存在的工具名一律不要调用，也不需要 `rclone`、`curl` 或 `tar`。侧边栏还有一个「备份管理」页面，与该工具共用同一份设置、凭据与任务历史。

## 一句话用法

```jsonc
{"action":"backup","jobId":"<已保存任务的jobId>","wait":true}
```

默认读取插件里保存的 WebDAV 连接（若页面里配置过）。**不要对已知的大目录直接默认全备**：先确认目录范围与体积，设置 `excludes` 排除依赖、构建产物、缓存和临时文件，或只备份明确的源码/数据子目录。没有配置时先看 `status`，再请用户在侧边栏「备份管理」页面填写连接信息，不要把账号密码写进提示或公开文档。

## 工具参数

`action` 必填，其余按需：

| 参数 | 适用 action | 说明 |
| --- | --- | --- |
| `jobId` | backup / cancel / settings | 备份任务 ID；settings 更新保存任务时指定目标 |
| `name` | backup / upload / settings | 任务名称或上传文件名；settings 保存任务时作为显示名称 |
| `sources` | backup / settings | 要归档的本地目录绝对路径数组；settings 保存任务时为非空字符串数组 |
| `excludes` | backup / settings | 排除规则字符串数组，如 `["node_modules","build","*.log"]`；省略则用任务默认排除 |
| `remoteDir` | backup / settings | 远端子目录（相对设置的初始路径），如 `project-source` |
| `keep` | backup / settings | 远端保留最近几份（1–365），更旧的 `*.tar.gz` 自动删除 |
| `enabled` | settings | 保存任务是否启用，默认 `true` |
| `watchEnabled` | settings | 是否开启文件变更防抖自动备份，默认 `false`；**仅在 DSH 运行时生效，不是 OS 计划任务，不启动初始全量备份** |
| `debounceSeconds` | settings | 文件变更防抖秒数，1–3600，默认 60 |
| `remotePath` | restore / download / delete_remote | 远端文件完整相对路径 |
| `targetDir` | restore | 恢复到的本地绝对目录；非空目录需 `overwrite:true` |
| `overwrite` | restore | 是否允许覆盖已存在的文件 |
| `path` | list_remote / upload / delete_remote / mkdir | 远端目录或文件路径 |
| `dir` | delete_remote | 删除时设为 true 表示整目录删除；工具 schema 只有 `dir`，没有 `recursive` 参数。列目录用 `list_remote`，不需要 `dir` |
| `url` / `username` / `password` / `basePath` / `trustAllCerts` | settings | 更新 WebDAV 连接设置；`password` 空串表示清除，密码只进 DSH 凭据库、不回显 |
| `dataBase64` | upload | 上传文件的 Base64 内容（**必填**，适合小文本/配置，≤64 MiB） |
| `wait` | backup / restore | 是否等任务结束再返回，默认 `true` |

`action` 取值：`status`、`backup`、`restore`、`list_remote`、`upload`、`download`、`delete_remote`、`mkdir`、`settings`、`test`、`cancel`。

### settings 保存任务

- 传 `sources` 新建任务；传已有 `jobId` 更新任务（未传字段保留，其他任务不变）。
- 可同时传 `name`、`excludes`、`remoteDir`、`keep`、`enabled`、`watchEnabled`、`debounceSeconds`。
- 新建任务默认 `enabled:true`、`schedule:{kind:'manual'}`、`watch:{enabled:false,debounceSeconds:60}`。
- 只传 `watchEnabled` / `debounceSeconds` / `enabled` 而没有 `sources` 或有效 `jobId` 会报错，不会悄悄忽略。

### status 实际返回字段

```jsonc
{
  "ok": true,
  "connection": { "configured": true },   // 仅 configured，不返回密码或掩码串
  "watchers": [ /* 各任务监视状态：jobId, enabled, watching, pending, lastChangeAt, lastBackupAt, error */ ],
  "configuredJobs": [ /* 保存任务的完整安全配置：jobId, name, enabled, sources, excludes, remoteDir, keep, schedule, watch */ ],
  "recent": [ /* 最近运行记录摘要 */ ],
  "jobs": [ /* 同 recent */ ],
  "active": null // 或当前活动任务摘要
}
```

## 推荐流程

1. **先看状态**：`{"action":"status"}`。看 `connection.configured`、`configuredJobs`、`watchers`、`recent`、`active`。需要验证远端连通性时调用 `{"action":"test"}`；不要宣称已实测通过某个服务。
2. **未配置或连接失败**（`E_NOT_CONFIGURED` / 401 / 超时）：不要盲目重试。让用户核对地址与账号密码，或让用户打开侧边栏「备份管理」页面填写后点「测试连接」。密码不要在任何回复里明文复述。
3. **备份项目源码**：大目录自动备份务必设排除，不要默认全量备份。建议排除 `node_modules/`、`build/`、`dist/`、`target/`、缓存、日志和临时文件；体积较大的数据库、第三方依赖和其他构建产物也应按项目实际情况排除。配置示例：
   ```jsonc
   {"action":"settings","name":"项目源码自动备份","sources":["/absolute/path/to/project"],"excludes":["node_modules","build","dist","target",".cache","*.log","*.tmp"],"remoteDir":"project-source","keep":5,"enabled":true,"watchEnabled":true,"debounceSeconds":60}
   ```
   目录路径与排除项请按实际环境填写；Windows 示例为 `C:\\projects\\demo`。大目录会耗时较久（先归档到本机临时文件，再流式上传），默认 `wait:true`，也可 `wait:false` 后轮询 `status`。
4. **备份数据**：数据单独建一个任务，不要把源码与数据混在一个大目录里。大型数据库（如 `*.sqlite3`、`*.db`）应确认是否已排除在源码任务外；运行时直接复制归档可能不一致，需独立的一致性方案：先停服务或用数据库自身的在线备份工具导出一致快照后再备份，并在任务名里标注。凭据、token、密钥文件属于敏感信息，上传前确认用户是否愿意放进远端归档，必要时用 `excludes` 排除。
5. **查看远端**：`{"action":"list_remote","path":"/"}`；目录优先展示，返回每个条目 `name/path/isDir/size/modified`。
6. **下载/恢复**：
   - 下载单个远端文件：`{"action":"download","remotePath":"backups/project-source/example.tar.gz"}` → 存到 `<DSH_HOME>/backup-manager/downloads/`，返回真实本地路径。示例中的远端路径应按实际初始路径与 `remoteDir` 替换。
   - 恢复归档：`{"action":"restore","remotePath":"backups/project-source/example.tar.gz","targetDir":"/absolute/path/to/restore","overwrite":false}`。目标目录非空且未允许覆盖会直接失败，先确认再决定是否 `overwrite:true`。恢复前建议先恢复到临时目录检查，再覆盖原目录。
   - 下载后想手工解压：用 `download` 取回本地路径即可，解压时注意归档来源与路径安全。
7. **清理**：`{"action":"delete_remote","path":"backups/project-source/old.tar.gz"}`。删除是不可撤销的，执行前必须向用户确认具体路径；删除整个目录时传 `dir:true`，不要传未定义的参数。

## 注意事项

- 请按项目实际目录检查默认排除项；`excludes` 可覆盖默认值，传 `[]` 表示不排除。排除仅作用于归档内容，不会删除源目录文件。
- 版本保留只清理指定 `remoteDir` 下符合 `*.tar.gz` 命名且超出 `keep` 份数的旧归档，不会动其他目录。
- 同一时刻只运行一个备份/恢复任务；需要终止用 `{"action":"cancel","jobId":"<id>"}`。
- 文件变更防抖自动备份**只在 DSH 运行时生效**，不是操作系统计划任务；DSH 退出期间不监测文件变更，也不会补做这段时间的备份；启用后不会在启动时做初始全量备份，仅监听后续文件变更并静默 `debounceSeconds` 秒后备份。
- 监视基于 `fs.watch`：源目录内指向外部的符号链接（symlink）其目标变化不会可靠触发备份；文件持续写入时触发的是非一致快照，数据库类文件请用独立一致性方案而非依赖此机制。
- WebDAV 密码保存在 DSH 凭据库，工具返回里只含 `configured`，不会出现明文或掩码串。
