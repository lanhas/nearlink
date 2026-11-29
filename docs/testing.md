# 验证

## 自动化

`npm test` 使用真实 HTTPS/TLS 监听器、独立证书和 SQLite 数据库，覆盖：

1. 双向设备发现、证书指纹验证、伪造 hello、拒绝公网地址。
2. Unicode/多行文本、纯文本保存、未读、送达确认、事件去重、冲突拒绝和中文搜索。
3. 三节点群邀请、成员端点交换、任意成员的群消息发送，以及两台设备的具名群聊。
4. 伪造消息发送者、修改既有群成员信息、未知设备发消息的拒绝。
5. 接收设备关闭与重启后的离线队列补发、身份持久化。
6. 48 MB 文件真实传输，途中暂停，重启接收节点，按实际偏移续传，摘要一致，逐接收者确认，越权/无效 Range 拒绝。
7. 空文件、Windows 保留文件名、路径穿越、中文超长文件名和内容篡改后的校验失败。
8. 资料、105 条本地记录、100 条分页、SQLite integrity_check。
9. 4 GiB 以上字节偏移的实际 Range 读取（稀疏文件，非完整传输；Windows CI 跳过以避免分配大文件）。
10. 真实 UDP 组播/广播自动发现两个 TLS 节点。CI 网络环境跳过这项，在本地运行。
11. 接收排队：超过 3 个并发时按顺序排队、可撤回，传输统计；设备资料刷新只在可见变化时通知界面；虚拟网桥过滤。

`tests/linux.test.ts` 使用真实更新辅助脚本完成 AppImage 替换与新版本启动失败后的回滚（路径含空格和单引号），用 `dpkg-deb` 构建真实 .deb 校验包名与版本，验证缺少 Linux 安装包的旧版清单（如 v0.1.2）仍然有效，检查辅助脚本在 bash 中关闭继承的描述符、在 dash 中安全跳过，以及开机启动 `.desktop` 文件的转义。`tests/windows-update.test.ts` 在 Windows 上用系统自带的 Windows PowerShell 运行真实的更新辅助脚本：新版本已正常启动后，若旧文件仍被占用（如杀毒软件扫描），便携版与安装版都不会回滚，只保留该文件并记录日志。

`npm run smoke` 启动真实 Electron 应用与两个真实通信节点，通过 UI 验证资料、纯文本与隔离、链接、群聊、图片接收预览、文件接收、搜索跳转、设备、传输、外观与通知设置的持久化，以及原生文件选择/剪贴板图片粘贴。Linux 上验证使用原生标题栏。没有桌面环境时使用 `xvfb-run -a npm run smoke`；`NEARLINK_SMOKE_SCALE=2` 以 2 倍像素密度生成文档截图。所有数据写入被 Git 忽略的 `.smoke/` 隔离目录。成功后生成测试报告和项目截图，应用正常使用不包含测试数据。

使用 `NEARLINK_EXECUTABLE=/path/to/Nearlink.app/Contents/MacOS/Nearlink npm run smoke` 可测试已打包的 macOS 应用；Windows 指向解包后的 `Nearlink.exe`；Linux 发布流程先用 `apt` 安装生成的 .deb，再测试 `/opt/Nearlink/nearlink`，并检查安装后的文件权限。

`tests/updater.test.ts` 验证更新清单签名、官方地址限制、版本比较、请求合并、流式下载校验、取消、离线重试、跨启动缓存恢复和退出顺序，损坏的包不会触发安装。

打包后执行 `npm run smoke:update`，以同一源码构建一个更高版本的隔离测试包，由本地服务器提供已签名的更新清单，实际下载、替换、重启，核对新版本、设备身份及 SQLite 聊天记录。macOS 额外模拟新版启动失败并验证旧版恢复；Windows 在一次性 CI runner 上分别验证 NSIS 安装版和便携版；Linux 验证 AppImage 更新与回滚（无需 FUSE），以 root 运行时还会安装 .deb 并验证软件包更新后自动重启。测试目录包含空格和单引号，以覆盖路径传递。测试发布包不会上传到 GitHub。

原生更新测试需要匹配内置公钥的 `NEARLINK_UPDATE_PRIVATE_KEY`；本地可从被 Git 忽略的 `.release-secrets/update-private-key.pem` 读取。密钥只用于测试清单签名，不传给测试应用。所有本地更新测试必须显式使用隔离数据目录；不覆盖真实用户安装。

## 验证边界

测试节点运行在同一主机上的真实网络端点；这不等于已经在用户的实体 Mac、Windows、Linux、路由器和防火墙之间完成互通测试。Windows 原生构建和 GUI 测试由 GitHub Actions 的 Windows runner 执行，macOS 由 Mac runner 执行，Linux 由 Ubuntu runner 在虚拟显示中执行。Ubuntu 24.04 runner 限制非特权用户命名空间，CI 会放开该限制以运行未安装的 Electron；已安装的 .deb 自带 AppArmor 配置。Linux 的托盘、通知、Dock 角标和 pkexec 授权窗口需要在真实桌面会话中确认。

发布后建议在真实设备检查首次网络权限、自动发现、手动连接与所需大小的文件传输。跨公网、IPv6、多网段路由、用户路由器的 AP 隔离不在首版保证范围内。文件使用 JS 安全整数与 HTTP 字节区间，没有 2 GB 的实现上限；本次完整文件自动化样本是 48 MB。
