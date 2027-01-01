# Zotero HoverGloss

[English](README.md) | **简体中文**

[![Zotero Version](https://img.shields.io/badge/Zotero-7%20--%2011-CC2936?style=flat-square)](https://www.zotero.org/)
[![Version](https://img.shields.io/badge/Version-1.0.9-007AFF?style=flat-square)](https://github.com/Anze-Xie/Zotero-HoverGloss)
[![License](https://img.shields.io/badge/License-MIT-34C759?style=flat-square)](LICENSE)
[![Listed in Zotero Chinese](https://zotero-chinese.com/badges/listed.svg)](https://zotero-chinese.com/plugins/)

面向 **Zotero 7 – 11** 的轻量级 PDF 悬停译文气泡插件。插件与 **[Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)** 无缝联动，支持按需保存术语/词句译文，并在整篇 PDF 中实现**纯鼠标悬停自动弹出**极简毛玻璃译文气泡，彻底告别反复划词与重复翻译。

## 效果预览

![Zotero HoverGloss Demo](image/demo1.png)

![operation](image/demo2.png)

---

## 核心特性

- **联动 Translate for Zotero，按需可选保存**
  - 在 PDF 阅读器中划选英文单词、术语或短句后，弹窗底部自动呈现保存栏并实时同步 `Translate for Zotero` 的译文结果。
  - 自动清理译文末尾多余的句号（如 `。`、`.`，保留省略号 `...` 及 `e.g.` 等常见缩写），支持保存前直接修改。
  - 不需要保存时直接点击空白处关闭，不产生多余高亮或冗余记录。
- **全篇 PDF 自动匹配与精准对齐**
  - 保存任一英文词条后，自动在整篇 PDF 的所有出现位置生成极细下划线（支持随时隐藏）。
  - 优先复用 Zotero 内置 PDF 引擎的逐字符精确边界框（`chars`），精准贴合双栏排版、两端对齐词距、跨行连字符与 `fi`/`fl` 连字。
- **极简毛玻璃悬停气泡**
  - 鼠标移至已保存词条上方即可自动弹出紧凑的中文译文气泡，无需再次划选或点击。
  - 自动适配 Zotero 浅色、护眼与深色阅读主题；鼠标移入气泡后可快捷点击 `✎` 编辑释义或 `×` 删除词条。
- **左侧栏独立「气泡」管理标签页**
  - 在 PDF 阅读器左侧栏顶部（缩略图 / 批注 / 大纲 / 书签 右侧）新增专属气泡标签页与数量角标，集中展示本篇全部已保存词条。
  - 支持关键词检索、原地编辑、单项删除、二次确认清空、开关下划线/已有高亮批注悬停，以及一键导出 Markdown 词表。
- **零侵入式交互与历史批注兼容**
  - 不修改 PDF.js 原生文字层，不影响正常划词、复制、缩放、搜索与标注操作。
  - 默认兼容你此前通过高亮批注记录的译文注释，悬停即可查看气泡（可在左侧栏或工具栏随时关闭）。

---

## 环境要求

| 项目 | 说明 |
| :--- | :--- |
| **Zotero 版本** | Zotero 7.0 – 11.*（已在 `manifest.json` 中声明 `strict_min_version: 6.999`、`strict_max_version: 11.*`） |
| **推荐搭配插件** | [Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)（若未安装也可直接在保存栏手动输入译文） |

---

## 安装指南

1. 从 [GitHub Releases](https://github.com/Anze-Xie/Zotero-HoverGloss/releases) 或本仓库根目录获取最新版本的 `zotero-hover-gloss.xpi`。
2. 打开 Zotero，依次点击顶部菜单 **工具 (Tools) → 插件 (Plugins / Add-ons)**。
3. 点击右上角齿轮图标，选择 **从文件安装插件 (Install Plugin From File...)**（也可直接将 `.xpi` 文件拖入插件管理窗口）。
4. 选中 `zotero-hover-gloss.xpi` 完成安装，并重启 Zotero 使插件生效。

---

## 使用说明

1. **划词与可选保存**：在 Zotero 内置 PDF 阅读器中划选英文词句，等待 `Translate for Zotero` 返回译文后，底部保存栏会自动填入并去除末尾句号；点击 **「保存气泡」**（或微调后按 `Enter`）即可保存。
2. **全篇悬停查看**：之后鼠标移到该词在当前 PDF 中的任意出现位置，上方会自动弹出毛玻璃中文气泡。
3. **快捷修改与删除**：
   - 方式一：将鼠标轻移进悬停气泡内，点击 `✎` 原地修改或 `×` 删除；
   - 方式二：打开左侧栏第 5 个 **气泡标签页**，搜索、编辑、删除或一键清空本篇所有词条；
   - 方式三：重新划选已保存的词条，在划词弹窗中点击 **「更新气泡」** 或 **「删」**。
4. **导出词表**：在左侧栏气泡面板点击 **「复制」**，即可将当前文献的术语表导出为 Markdown 表格。

---

## 数据存储与 Zotero 数据目录

本插件采用 **按篇独立存储** 策略，避免所有文献堆叠在单个超长 JSON 文件中：

1. **常规文献条目（默认，推荐）——条目下独立子笔记**
   - 当你为某篇论文保存第一个悬停气泡时，插件会自动在该论文条目下创建一条专属子笔记 **`Hover Gloss 气泡词表`**（紧跟在 `PDF` 附件下方显示）：
     ```text
     ▾ A Multi-Segment, Soft Growing Robot with Selective Steering
       ├─ PDF
       └─ Hover Gloss 气泡词表
     ```
   - 笔记内部为清晰的 Markdown/HTML 双列表格（英文词条 / 中文释义），可在 Zotero 笔记编辑器中直接查看、搜索或手工编辑，修改后会自动实时同步回 PDF 悬停气泡。
   - **随 Zotero 官方同步自动多设备同步**，删除文献时随条目一并管理；清空某篇论文全部气泡后会自动清理空子笔记。
2. **独立无父条目 PDF 附件（回退方案）**
   - 对于直接拖入 Zotero 且尚未归属文献条目的独立 PDF，按附件 Key 单独保存至 `<Zotero 数据目录>/hover-gloss/<附件Key>.json`（一篇一文件）。

### 如何查找当前 Zotero 数据目录（推荐）

无论是否修改过默认存储路径，最准确的方式是在 Zotero 内直接打开：

1. 打开 Zotero 软件；
2. 点击顶部菜单 **编辑 (Edit) → 设置 / 首选项 (Settings / Preferences) → 高级 (Advanced) → 文件和文件夹 (Files and Folders)**；
3. 在 **数据存储位置 (Data Directory Location)** 区域点击 **打开数据文件夹 (Show Data Directory)**。

打开后的文件夹即为当前生效的 Zotero 数据目录，通常包含以下核心内容：

- `zotero.sqlite`：文献条目、子笔记（含每篇论文的 `Hover Gloss 气泡词表`）与元数据核心数据库
- `storage/`：PDF 附件等本地文件存储目录
- `hover-gloss/`：独立无父条目 PDF 的单篇词表目录（仅当存在独立 PDF 词条时生成）

### 各操作系统默认数据目录位置

| 操作系统 | 默认数据目录路径 | 说明 |
| :--- | :--- | :--- |
| **Windows** | `C:\Users\<用户名>\Zotero` | 配置与配置文件目录通常位于 `C:\Users\<用户名>\AppData\Roaming\Zotero` |
| **macOS** | `~/Zotero` | 配置目录通常位于 `~/Library/Application Support/Zotero` |
| **Linux** | `~/Zotero` | 配置目录通常位于 `~/.zotero/zotero/` |

### 备份与迁移注意事项

- **操作前完全退出 Zotero**：备份、复制或迁移数据目录前务必完全关闭 Zotero，避免文件被占用导致复制不完整或写入损坏。
- **切勿直接放进网盘同步文件夹**：不要将整个 Zotero 数据目录直接放在 OneDrive、iCloud、坚果云等网盘同步目录中，以免多端冲突损坏 `zotero.sqlite` 数据库。文献、子笔记词表与附件跨设备同步建议使用 Zotero 官方同步或 WebDAV。
- **自定义目录迁移需完整复制**：若通过 **使用自定义位置 (Custom)** 将数据目录迁移至非系统盘（如 `D:\ZoteroData`），请将原目录下的 `zotero.sqlite`、`storage/`、`hover-gloss/` 等文件完整复制至目标路径，并在迁移前后做好完整备份。

---

## 本地开发与构建

### 目录结构

```text
Zotero-HoverGloss/
├── addon/
│   ├── manifest.json                 # Zotero 7–11 插件清单
│   ├── bootstrap.js                  # Restartless 插件生命周期入口
│   └── chrome/content/
│       ├── icon.svg                  # 插件图标
│       ├── matcher.js                # 词条规范化、逐字符坐标匹配与译文清洗
│       ├── storage.js                # 条目下独立子笔记词表存储、单篇回退与 Markdown 导出
│       ├── readerBridge.js           # Zotero 阅读器桥接、悬停气泡与左侧栏面板
│       └── styles.css                # 极简毛玻璃主题样式
├── image/
│   └── demo.png                      # 演示效果截图
├── scripts/
│   └── build-xpi.mjs                 # 零依赖 Node.js XPI 打包脚本
├── tests/
│   └── matcher.test.mjs              # 匹配与译文清理单元测试
├── LICENSE
├── README.md                         # 英文文档
└── README_zh.md                      # 简体中文文档
```

### 运行测试与重新打包

要求 Node.js 18+（无需额外 `npm install` 依赖）：

```bash
# 运行单元测试
node --test tests/matcher.test.mjs

# 打包生成根目录下的 zotero-hover-gloss.xpi
node scripts/build-xpi.mjs
```

---

## 作者与开源协议

- **Author**: [Anze Xie](https://github.com/Anze-Xie)
- **Repository**: [https://github.com/Anze-Xie/Zotero-HoverGloss](https://github.com/Anze-Xie/Zotero-HoverGloss)
- **License**: [MIT License](LICENSE)
