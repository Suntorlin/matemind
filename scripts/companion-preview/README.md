# 小哈语音页

只有一个房间：Gemini 4 Live 是小脑，负责听、接话和转述；Matemind 里常驻的「小哈」数字员工会话是大脑，负责查工作。结构和规则见[对话和设备说明](../../web/src/companion/README.md)。

## 运行

1. 在 Matemind 里建一个数字员工当大脑，记下它的 ID。大脑用 `scripts/companion-brain/hub.ts` 读本机 Matemind。
2. 用独立域名和 HTTPS 接入 Cloudflare Access，只允许本人账号。隧道指向这个服务，不能指向 Hub。服务端还会校验签名、签发方、应用、过期时间和账号，不能只凭转发的邮箱头登录。
3. 从仓库根目录构建页面，设置下表参数后启动。密钥、配置和日志都放在仓库外。

```sh
bun run --cwd web vite build -c vite.companion.config.ts
bun --no-env-file scripts/companion-preview/serve.ts
```

| 环境变量 | 用途 |
| --- | --- |
| VOICE_PREVIEW_PORT、VOICE_HUB_PORT | 服务端口和本机 Hub 端口，服务只监听回环地址 |
| VOICE_SITE | 构建产物目录，默认构建到 web/dist/voice |
| VOICE_ORIGIN | 页面来源，例如 https://matemind.example.com，不带末尾斜杠 |
| VOICE_ACCESS_ISSUER、VOICE_ACCESS_AUDIENCE、VOICE_OWNER | 访问网关签发方、应用受众、唯一允许的账号邮箱 |
| VOICE_HUB_SETTINGS | 本机 Hub 的设置文件，服务端用它换短期登录 |
| VOICE_BRAIN_EMPLOYEE | 当大脑的数字员工 ID |
| VOICE_GEMINI_KEY_FILE | 开了结算的 Gemini 密钥文件（0600，只含 `key`） |
| VOICE_GEMINI_TRIAL_FILE | 或者：24 小时内到期的试用密钥文件（含 `key` 和 `expires`），和上一项二选一 |

没有密钥或试用最后一分钟，页面显示「大脑房间没开」。

## 边界

- 服务只开三类接口：房间状态、Gemini 单次令牌、问大脑。其余一律 403。浏览器拿不到 Gemini 密钥和 Hub 凭据。
- 令牌只能用一次，配置锁定为大脑房间的 MINIMAL 设置，每分钟最多签 3 个。
- Google 收到用户原声和大脑写的「小哈说」一句话。大脑的依据和工作记录留在 Matemind。
- 摄像头只给「看着我」用（Permissions-Policy 允许本站摄像头），本机人脸模型需要 `wasm-unsafe-eval`。模型和运行库放在 `assets/face/`，不连第三方。
- 大脑请求按登录隔离，每人最多同时等 2 件，内层 150 秒超时。挂断时这通电话的请求都不再等。

## 验收

未登录应看到网关。登录后点「同意并开始」，问「现在有什么事等我处理」。小脑应先说一句垫话，界面显示「Matemind 在查」，十几秒后念出结论。大脑在查时插一句闲聊，结论应等闲聊说完再念。切到别的页面再问一句，应照常回答；超过 10 分钟的通话应自动换连接、不挂断。点「结束对话」后麦克风应关闭。
