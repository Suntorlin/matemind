# H01 本机对话

Qwen3-8B 负责对话和选择候选意图。Hub 独立核对工作结果。语音转写服务和系统朗读各自独立，打字也能聊天。

## 运行

在 Apple Silicon Mac 上准备本地的 Qwen3-8B-4bit 模型目录。测试使用 MLX 和 mlx-lm 0.31.1。服务只读已下载的权重，不从网络下载模型。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install 'mlx-lm==0.31.1'
export MATEMIND_COMPANION_MODEL="$HOME/models/Qwen3-8B-4bit"
export MATEMIND_COMPANION_SOCKET="$HOME/.matemind-dev/companion/chat.sock"
mkdir -p -m 700 "$(dirname "$MATEMIND_COMPANION_SOCKET")"
.venv/bin/python scripts/companion-mlx/server.py
```

把同一个 MATEMIND_COMPANION_SOCKET 路径提供给开发 Hub。服务用独立进程运行，一次生成一条回复。不要将这个套接字放进共享目录。若进程异常退出，确认旧进程已停止再清理遗留的套接字。

## 边界

- 浏览器只提供问题、最多四轮闲聊、音频模式和受限上下文。另有独立的确认请求。登录校验沿用工作区的原接口。
- Hub 给模型的第一步说明只有能力概览和当前权限范围。需要进一步判断时，只传一组动作说明，不带聊天历史。模型不能指定对象标识、接口、参数或授权。确认单不经过模型。
- 工作区返回的记录、录音和认证信息都不注入模型。用户自己输入或说出的内容会进入模型，请勿在问句中放口令。
- 普通对话默认说一两个短句。保留之前的条件，改口按最后一句。追问原因或后果时给具体理由，用户要细节时再展开。不按字数硬切。选择动作时不用闲聊提示。
- 禁用思考输出。一条普通回答最多 160 个词元，选择动作最多 235 个。最多同时接收两个推理请求。超时或断开时中止本轮，界面不会拿别的工作状态代答。
- 进程最多缓存四份系统提示的计算结果。边界在第一条用户消息之前，不缓存问答。只有分词前缀完全吻合且缓存可安全复用时才采用。设置 MATEMIND_COMPANION_CACHE_DISABLED=1 可关闭。排队时已取消的请求不再推理。
- 默认不开启写入和会话正文。开关、测试命令和设备边界见[小哈接入说明](../../web/src/companion/README.md)。
