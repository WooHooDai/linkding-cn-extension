# linkding-cn 书签管理器

简体中文 · [English](./README_EN.md)

[linkding-cn](https://github.com/WooHooDai/linkding-cn) 的配套浏览器扩展，兼容支持 [linkding](https://github.com/sissbruecker/linkding)

|                                  收藏 & 编辑                                  |                                   搜索                                   |
| :---------------------------------------------------------------------------: | :----------------------------------------------------------------------: |
| <img src="./assets/screenshots/popup.png" width="300" alt="收藏与编辑面板" /> | <img src="./assets/screenshots/search.png" width="522" alt="搜索浮层" /> |

## 功能特性

- 收藏
  - 普通收藏：点击图标/键盘快捷键/右键菜单触发，弹出收藏面板
  - **静默收藏**：键盘快捷键触发，无弹窗收藏当前页面
  - 标识页面：自动检查并标识已收藏页面
  - 自动快照：收藏时可自动调用 SingleFile 快照并上传
  - 手动快照：已收藏页面在作者/日期行下方查看最新快照；无快照时点击 +、已有快照时点击 ↻，只调用当前浏览器 SingleFile 插件生成新快照并更新为最新，不触发服务端补建
  - 阅读页：书签还没有快照时，点「阅读页」会先用 SingleFile 生成并上传，成功才打开；失败只提示原因，不会静默改由服务端生成
- 编辑
  - 就地编辑：点击图标，即可编辑标题、作者、标签、书签状态（未读、分享）、描述、笔记
  - **快捷标签**：设置快捷标签后，可在弹出面板中点选添加/移除标签
- 搜索
  - 全局搜索：键盘快捷键触发，弹出搜索框
  - 完整引擎：支持 linkding-cn 的全部搜索语法
    - **`#`：支持完整的标签联想能力**
    - **`~`：可列出全部智能过滤器**
    - `/`：可列出全部搜索限定关键词
    - `+`/`-`：可列出全部`有/无`类型筛选器
  - 历史记录：记录最近搜索、最近打开页面历史，方便再次使用
  - 常用搜索：可从最近搜索词添加常用搜索词，一键复用
  - 搜索专用页：系统页面、扩展页面、PDF 阅读器等无法注入搜索框的地方，改为在扩展自己的搜索页里搜；页面固定成一个标签页、只复用一份，收起即自动关闭
- **主题**：跟随系统、浅色、深色三态，弹窗、设置页、搜索页与页面内搜索浮层统一生效
- **多实例/多账户**：支持连接多个实例/多个账户，收藏、搜索时可快速切换目标实例/账户
- Manifest V3，支持 Chrome、Edge、Firefox
- 多语言：支持简体中文、English

## 快捷键

- 激活扩展（收藏当前页面）：`Alt + Shift + L` / `Option + Shift + L`
- 搜索书签：`Alt + Shift + F` / `Option + Shift + F`
- 静默收藏：`Alt + Shift + S` / `Option + Shift + S`

## 安装 & 使用

通过 [GitHub Releases](https://github.com/WooHooDai/linkding-cn-extension/releases/latest) 下载最新插件包（Chrome 与 Edge 共用同一个 Chromium 包，不需要分开下载）：

1. 打开最新 Release，按浏览器下载：
   - Chrome/Edge：`linkding-cn-extension-chrome-<版本>.zip`
   - Firefox：`linkding-cn-extension-firefox-<版本>.zip`
2. 解压对应插件包
3. 在浏览器中加载解压后的文件夹
   - Chrome：设置 -> 扩展程序 -> 管理扩展程序 -> 开启“开发者模式” -> 加载未打包的扩展程序
   - Edge：设置 -> 扩展 -> 管理扩展 -> 开启“开发人员模式” -> 加载解压缩的扩展
   - Firefox：地址栏输入`about:debugging#/runtime/this-firefox` -> 临时载入附加组件 -> 选择解压目录里的 `manifest.json`
     > Firefox 官方版不允许安装未签名扩展；上面的临时载入在浏览器重启后失效，长期安装需要 AMO 签名。
4. 打开扩展设置 -> 配置实例 -> 点击“测试”

## 兼容说明

插件部分能力需要实例服务端的支持，因此[linkding](https://github.com/sissbruecker/linkding)作为实例时如下能力会缺失或受限
推荐部署[linkding-cn](https://github.com/WooHooDai/linkding-cn)最新版本

| 能力         | linkding-cn                                                | linkding                    |
| ------------ | ---------------------------------------------------------- | --------------------------- |
| 高级搜索语法 | ✅ 支持 `~` 智能过滤器、`/` 搜索范围、`+`/`-` 字段是否有值 | ❌ 不支持                   |
| 删除         | ✅ 移入回收站，或彻底删除                                  | ⚠️ 仅彻底删除               |
| 作者字段     | ✅ 支持                                                    | ❌ 不支持                   |
| 标签联想     | ✅ 原文前缀/包含 + 中文全拼/首字母                         | ⚠️ 原文前缀/包含，无拼音    |
| 自动标签     | ✅ 自动标签可取消                                          | ⚠️ 自动标签不可在插件端取消 |

## License

MIT。详见 [LICENSE](./LICENSE)。
