# SSH 连接守护

独立拓展 `ssh-connection-guard`（[拓展仓](https://github.com/wangbingnan136/codex-max-extensions)），在管理器「功能增强 → 官方目录与导入」安装。失败阈值仍在 Codex 内「codex-max」→「远程连接」里设置，受拓展总开关控制。连接目录由宿主 `83-connection-directory.js` 统一订阅，与侧栏环境切换器和远程连接控制台共用。卸载后停止监控，已有项目和已暂停的连接偏好保留。

对同一 SSH 主机观察到连续失败达到阈值（默认三次，可在「远程连接」里调为 1–20 次）的「connecting → error」后，调用 Codex 原生 `remoteConnections.setAutoConnect({ hostId, autoConnect: false })`，等同关闭该主机在原生设置里的连接开关。成功回执后提示一次。成功连接清零；用户在 Codex「设置 → 连接 → SSH」重新开启该主机时，重新获得同样次数的机会。

- 只处理原生 SSH 目录中开启自动连接的主机，不处理本机、WSL 或手机远控。
- 原生 `stop_process`、断开、重复错误通知和订阅时的旧错误快照不增加次数，也不清除已累计失败。开始连接后才把下一次 error 计为一次失败。
- 不主动发起连接、没有轮询。订阅原生目录和连接状态，同应用的多个窗口通过 Web Lock 只保留一个执行者。
- 关闭前重新读取连接状态；如果已经连接成功、新一轮连接已开始、用户改了开关或模块已卸载，则放弃过期关闭。
- 关闭的是原生自动连接偏好，不删除服务器、项目、会话、SSH 配置、密钥或远端文件。自动连接关闭会让 Codex 断开该主机；服务端已经开始处理的关闭请求不能撤回。
- 热重注入保留当前窗口内已累计次数。页面刷新或应用重启会重新累计失败次数；已经暂停的原生连接偏好持久保留，不会因停用模块或重启而自动恢复。
- 原生接口不兼容、订阅中断或关闭失败时报告模块异常，不伪称暂停成功。可关闭再开启模块重建订阅，或直接在原生 SSH 设置手动停用异常主机。

当前原生适配按本机 ChatGPT/Codex 26.1201.41126 的运行时代码与只读事件核验：`remoteConnections.catalog.subscribe`、`appServerLifecycle.subscribeConnectionState`、`remoteConnections.getState` 和设置页同款 `setAutoConnect`。没有修改官方安装文件、数据库或认证信息。

## 在远程连接里使用密码

在「远程连接 → 添加服务器」或「编辑」中，先粘贴 SSH 命令，再把密码填入单独的「SSH 登录密码」框。已有主机显示「需要密码」时，也可以点「输入 SSH 密码」。请勿把密码粘贴到命令栏。

- 留空继续使用原来的密钥配置。填写后，宿主通过系统 OpenSSH 直连目标，用密码登录一次。首次连接要核对用户名、地址、端口和服务器指纹。用户名留空时，密码直连使用本机用户名。指纹变化或密码不正确时，不会覆盖原有 SSH 配置。
- 密码不会写入配置、复制的命令或主机列表。只用密码登录时，本次可查看硬件状态，之后刷新可能需要重新输入密码。跳板机和多因素验证请使用已配置好的 SSH 密钥。
- 需要 Codex 自动连接时，可以主动勾选添加公钥。可填写已有无口令私钥的绝对路径或以 `~/` 开头的路径。留空会在本机 `~/.ssh` 下新建专用密钥。宿主只向远端 `~/.ssh/authorized_keys` 追加公钥，再用这把密钥直连验证。验证失败会保留原配置，并提示本地私钥路径。远端公钥可能已经写入，清除本机连接记录不会撤销它。

## 验证

```text
node --test apps/codex-max-manager/src/ssh-connection-guard.test.ts
(cd ../codex-max-extensions && node --test tests/ssh-connection-guard.test.ts tests/sidebar-env-filter.test.ts)
node scripts/assemble-renderer-inject.mjs --check
cargo test -p codex-max-core --test ssh_password
```

测试覆盖真实状态序列、重复错误去重、每主机隔离、成功清零、手动恢复、异步竞态、关闭失败、订阅回收及总开关。跨窗口互斥使用浏览器原生 Web Locks，不以 DOM 文案或原生重试计数推测失败次数。

2026-12-07 本机只观察验收：用此模块订阅真实目录/状态并读取原生最新状态，关闭操作替换为记录，不执行写入；35秒窗口内5台持续失败的主机均在计数为3时触发应暂停，错误数为0，最终回收两个订阅。此验收验证事件接入与计数，不等于已经在当前运行实例启用守护或验证真实断开动作。
