---
title: 管理工具 Linux 版安装
description: 在 Ubuntu、Debian 电脑上下载、安装、更新和卸载星芒 AI 管理工具。
---

# 管理工具 Linux 版安装

<p class="manager-lead">Linux 版同样可以一键安装 Codex CLI、Claude Code、Grok CLI，并自动完成本站配置。暂不提供 Codex 桌面端、Claude Desktop 等桌面应用。</p>

**适用的电脑：** Ubuntu 22.04 / 24.04、Debian 12，需要带桌面（服务器版没有桌面，无法使用）。x64（Intel / AMD）与 ARM 处理器均可使用。统信 UOS、银河麒麟等其他系统尚未逐一验证。

[下载](#linux-download) → [安装](#linux-install) → [更新](#linux-update) → [卸载](#linux-uninstall)

## 1. 下载安装包 {#linux-download}

1. 按 Ctrl+Alt+T 打开终端，输入 `dpkg --print-architecture` 后按回车键。显示 `amd64` 时选择「Intel / AMD 处理器」，显示 `arm64` 时选择「ARM 处理器」。
2. 打开 [下载管理工具](/guide/manager#download-installers)，点击「Linux」，在对应的处理器类型下点击「下载 DEB」。

**完成标志：** 「下载」文件夹中出现 `xingmang-ai-manager_版本号_amd64.deb`（ARM 处理器为 `_arm64.deb`）。

## 2. 安装 {#linux-install}

1. 双击下载好的 DEB 文件。在弹出的「应用中心」（部分电脑名为「Ubuntu 软件」或「软件」）中点击「安装」，按提示输入开机密码。
2. 双击后没有反应、打开的是解压软件，或安装没有成功时，改用终端安装：在「下载」文件夹的空白处单击右键，选择「在终端中打开」，输入 `sudo apt install ./xingmang-ai-manager_`，按 Tab 键补全文件名后按回车键，再输入开机密码并按回车键。输入密码时屏幕上不显示任何字符，属正常现象。
3. 安装完成后打开应用菜单（Ubuntu 点击屏幕左下角的「显示应用」），搜索「星芒」，打开「星芒AI管理工具」。

**完成标志：** 能打开管理工具的欢迎页。接下来按 [管理工具使用教程](/guide/manager#manager-account) 从第 2 步开始，登录本站账号并安装工具。

**没有完成：** 终端提示当前用户「不在 sudoers 文件中」时，说明这个账号没有安装软件的权限，请联系电脑的管理员。其他错误请将终端中的完整提示复制给 [本站客服](/contact)。

## 3. 更新 {#linux-update}

1. 星芒提示有新版本时，点击「安装新版本」。星芒会先关闭，再打开安装窗口。
2. 在安装窗口中按提示操作并输入开机密码。部分电脑打开的是命令窗口，在「开机密码：」后输入开机密码并按回车键。
3. 安装完成后，从应用菜单重新打开星芒。

**没有装上：** 重新打开星芒时会提示上次未安装成功，再次点击「安装新版本」即可，这次将改用命令窗口安装。也可以回到下载区下载新版安装包，按第 2 步重新安装，已安装的工具和设置都会保留。

## 4. 卸载 {#linux-uninstall}

打开终端，输入 `sudo apt remove xingmang-ai-manager` 后按回车键，再输入开机密码并按回车键。已安装的 Codex CLI、Claude Code、Grok CLI 不会随之删除。

遇到问题时，请准备好系统版本（例如 Ubuntu 24.04）和完整的错误提示，联系 [本站客服](/contact)。
