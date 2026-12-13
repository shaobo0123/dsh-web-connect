# DSH Web Connect · 远程连接

在手机浏览器里访问同一局域网内运行的 **DeepSeek Harness Desktop**。左下角**头像右侧提供手机快捷图标**，一键弹窗开启并扫码登录，无需在手机安装客户端，也不需要把 DSH 登录令牌发到手机。

> 社区插件，非 DeepSeek 官方项目。**登录者拥有 DSH 所有者权限**，可通过 DSH 访问文件、执行命令。只在可信私有网络中开启，不要做公网端口转发。关闭插件不会撤销已执行的操作。

## 环境与安装

- Windows / macOS 桌面版 DSH `0.3.0-rc.1`。
- 使用 Node.js 内置加密模块生成临时 HTTPS 证书，不依赖外部 OpenSSL、Git 或 Homebrew。
- 手机和电脑位于同一个 IPv4 子网，且 Wi-Fi 未开启客户端隔离。
- 本插件为纯 JS 且零依赖，无需构建步骤。

### 方式一：DSH 图形界面直接安装（推荐）

1. 打开 DSH 左侧栏 **插件** → **添加插件**。
2. 直接输入包名（npm）：
   ```text
   dsh-web-connect
   ```
   或输入 GitHub 仓库地址：
   ```text
   github:shaobo0123/dsh-web-connect
   ```
3. 点击 **安装**，再选择 **立即启用**。

### 方式二：命令行安装

```bash
dsh plugin --profile desktop add dsh-web-connect
# 或从 GitHub 安装：
dsh plugin --profile desktop add github:shaobo0123/dsh-web-connect
```

### 方式三：下载源码后本地目录安装

在 GitHub 点击 **Code → Download ZIP**，解压后打开 DSH 的 **插件 → 添加插件**，选择包含 `package.json` 的目录，安装并启用（请保留该目录）。

> 本地开发版 `@local/lan-simple` 与本项目共用同一局域网控制路由，不要同时启用。

## 连接手机

1. 点击左下角**头像右侧的手机图标**（或打开 **设置 → 远程连接**），选择实际使用的网卡，默认端口 `14040`。
2. 首次设置至少 6 个字符的独立密码，点击 **开启远程连接**。以后留空可以复用密码，输入新密码可更换。开启后手机图标右上角会亮起绿点提示。
3. 手机扫描二维码或打开复制的 HTTPS 地址。二维码只包含地址，不包含密码。
4. 每次开启都会生成新的自签名证书。请在浏览器中核对证书 SHA-256 指纹与电脑端显示的值。无法确认时不要输入密码。
5. 输入访问密码。要结束访问，点击 **关闭并断开所有设备**。退出 DSH 或开启满 8 小时也会断开。
6. 如需每次启动软件自动开启，可勾选面板底部的 **启动 DSH 时自动开启远程连接**（默认关闭；开启后将沿用已保存密码、网卡和端口自动启动，若网卡 IP 变动会自动切到首个可用局域网网卡）。

密码仅保存随机盐和 scrypt 校验值。Windows 位置为 `%LOCALAPPDATA%\DSH-LanSimple\verifier.json`，macOS 为 `~/Library/Application Support/DSH-LanSimple/verifier.json`。重置时先关闭访问，删除该文件并重启 DSH。重新开启后手机需重新登录。

## 排查和测试

- 手机打不开：检查所选网卡是否为实际 Wi-Fi 网卡而非虚拟网卡，确认防火墙仅在可信专用网络允许对应端口。插件不会修改防火墙。
- 开发测试：在具备局域网 IPv4 地址的电脑上用 Node.js 20+ 运行 `npm test`，覆盖 HTTPS 网关、密码校验、来源检查、登录会话和关闭监听。

二维码在本地生成，第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
