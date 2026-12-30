<p align="center"><img src="web/avatar.webp" alt="白璃" width="88"></p>
<h1 align="center">白璃 · BaiLi Mobile</h1>

<p align="center">用自己的 API Key，在安卓手机上聊天、读文件、画图，也可以连接电脑上的 Codex。</p>

<p align="center">
  <a href="https://github.com/rentzmekyla-sudo/BaiLi-Mobile/releases/download/v1.6.0/BaiLi-Mobile-1.6.0.apk"><strong>下载安卓 APK · v1.6.0</strong></a> ·
  <a href="https://github.com/rentzmekyla-sudo/BaiLi-Mobile/releases/download/v1.6.0/BaiLi-Mobile-Assistant-1.0.1.zip"><strong>下载白璃手机助手</strong></a> ·
  <a href="https://github.com/rentzmekyla-sudo/BaiLi-Mobile/releases/tag/v1.6.0">发布说明</a>
</p>

## 免责声明

白璃是一款独立开发的「风味 ChatGPT」安卓客户端，界面与交互设计参考了 ChatGPT。白璃并非 OpenAI 官方产品，与 OpenAI 没有隶属、合作或授权关系。

**没有 ChatGPT 订阅也可以使用。** 你可以自由选择兼容的 API 服务商，填写自己的接口地址、API Key 和模型名称。ChatGPT 订阅与 API 计费相互独立。白璃不提供免费额度，实际费用及数据处理规则以你选择的服务商为准。

## 安装

**只用手机聊天**：安卓 8.0 及以上，安装 [白璃 v1.6.0](https://github.com/rentzmekyla-sudo/BaiLi-Mobile/releases/download/v1.6.0/BaiLi-Mobile-1.6.0.apk) 即可，无需电脑或插件。

1. 打开 **设置 → 聊天 API**，填写服务商提供的 HTTPS 接口地址、密钥和可用模型名。默认地址是橘子，请先确认地址和密钥属于同一家服务商。
2. 选择 **Responses** 或 **Chat Completions**，保存后就可以开始聊天。若服务商不支持流式用量统计，可以关闭「逐字显示回复」。
3. 要画图时，在 **设置 → 生图设置** 中选择生图服务，也可以单独配置生图密钥。

**想用手机连接电脑**：另下载 [白璃手机助手 ZIP](https://github.com/rentzmekyla-sudo/BaiLi-Mobile/releases/download/v1.6.0/BaiLi-Mobile-Assistant-1.0.1.zip)，解压时保留 `plugin/` 和 `pc/` 两个同级文件夹。

1. 在 Windows 上安装 Node.js 22 或更新版本，确认电脑上的 Codex 可以正常使用。
2. 运行 `plugin/安装插件.cmd`，按[插件说明](plugin/README.md)完成安装，在 Codex 中说「打开白璃手机助手」。也可以直接运行 `pc/启动白璃.cmd` 打开配对页。
3. 手机与电脑接入同一局域网，在配对页选择与手机同网段的地址并生成配对码，打开手机的 **工作 → 配对电脑** 扫码。工作任务使用电脑端 Codex 的登录和模型配置。

## 记忆本

试着说「记住我喜欢先看结论」。如果回复下方出现「建议记住」，可以直接保存、编辑后保存，或者忽略。更新已有记忆时，会同时显示原文和建议内容。**只有确认后，建议才会写入记忆本。**

<p align="center">
  <img src="docs/images/memory-offer.png" width="40%" alt="回复下方的记忆建议，可忽略、编辑或保存">
  <img src="docs/images/memory-book.png" width="40%" alt="记忆本中的范围选择、手写记忆和已确认条目">
</p>

点聊天页右上角的「共享记忆」或「仅此对话」打开记忆本。选择「同人设共享」时，使用同一人设且开启共享的对话会共用一本记忆；选择「仅此对话」时，使用当前对话自己的记忆。切换范围后点「保存记忆」生效。

记忆保存在手机上。发送消息时，当前范围的手写记忆和已确认条目会随请求发给你选择的聊天服务商。取消勾选「记忆建议」并保存，可以为所有人设关闭新建议。已有记忆仍然生效，可在记忆本中编辑或删除。

## 聊天与账本

点回复下方的复制按钮可保留原始 Markdown，也可以单独复制代码和引用。长文支持分段复制或保存为 TXT。点网页链接可用系统浏览器打开。

<p align="center">
  <img src="docs/images/chat.png" width="40%" alt="聊天输入框下方的用量栏">
  <img src="docs/images/ledger.png" width="40%" alt="白璃的小账本，显示用量及请求明细">
</p>

截图使用演示数据。点击聊天输入框下方的用量栏，切换「当前对话」和「全部对话」，可以查看输入、输出、缓存命中、上下文和生图次数。

- **实报**：采用接口返回的费用，分币种展示。
- **缓存详情**：在请求明细中查看相邻请求有多少条相同的开头消息，以及提示词、工具或缓存标识是否变化。实际命中量以服务商返回的数据为准。
- **估算**：按模型单价和倍率计算。没有内置价格时，在「计费与上下文」里手动填写；依据不足会显示「未计价」。
- **橘子账户**：使用对应接口时可以手动查余额和今日实扣，可能包含其他设备的消费，不与本地账本重复相加。

聊天记录和明细保存在手机上。发送聊天、文件、图片或发起搜索时，所需内容会传给对应服务；连接电脑处理工作时，任务会发给已配对的电脑。删除对话也会删除该对话的本地明细。

## 从源码构建

安卓项目使用 Java 和系统 WebView，网页资源在 `web/`，原生代码在 `android/`。Windows 上需要 PowerShell、JDK 17 或更新版本，以及系统自带的 curl 和 tar。在仓库根目录运行：

```powershell
.\android\build.ps1
```

首次构建会下载并验证 Android 35 构建工具和平台文件，在 `.build/keys/` 创建本地签名，输出 `dist/Baili.apk`。请私下备份自己的签名文件。自行编译的版本与发行版签名不同，不能互相覆盖。

电脑配对服务在 [pc/](pc/)，Codex 插件、安装脚本与使用说明在 [plugin/](plugin/)。插件包保留这两个目录，不依赖开发者电脑上的安装路径。

## 第三方组件

- [ZXing Core 3.5.3](android/lib/LICENSE-ZXing.txt) 用于识别二维码。
- [markdown-it](web/markdown-it-LICENSE.txt) 用于渲染聊天内容。
- Lucide 提供[手机端图标](web/Lucide-LICENSE.txt)和[电脑端图标](pc/vendor/LICENSE)。
- [QR Code Generator](pc/vendor/qrcode-LICENSE) 用于生成配对二维码。

