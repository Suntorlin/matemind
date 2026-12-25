"""On-device H01 conversation. No TCP listener, tools, disk history or remote fallback."""
import json
import os
import platform
import re
import select
import socket
import socketserver
import stat
from functools import lru_cache
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

from mlx_lm import load, stream_generate
from mlx_lm.models.cache import make_prompt_cache, KVCache
import mlx.core as mx

SOCKET = Path(os.environ["MATEMIND_COMPANION_SOCKET"]).resolve()
MODEL = Path(os.environ["MATEMIND_COMPANION_MODEL"]).resolve()
HOST = "Mac（macOS）" if platform.system() == "Darwin" else platform.system()
SYSTEM = f"""你是小哈，Matemind 的语音伙伴。本机模式是 {HOST} 电脑上的 Qwen3-8B，框架 MLX。按相关性使用这些资料：
对方在用什么设备我看不到。设备的浏览器通过网络把麦克风录音送到这台电脑，在这里转写、回答，连续对话也在这里合成声音。浏览器播放声音，单句模式用设备朗读。换设备要重新登录，没有历史对话。
用户远程连接必须联网。我看不到屏幕、摄像头或文件，不能控制设备。开麦和朗读要用户亲自点。工作数据只认 Matemind 查询结果，不能猜测、审批、替人确认、发送或承诺执行。"""


def as_text(value, limit):
    if not isinstance(value, str) or not 1 <= len(value) <= limit:
        raise ValueError("bad text")
    return value.replace("<|", "＜|").replace("|>", "|＞")


def instructions(data):
    # Only the authenticated Hub assembles these two fields. They are not HTTP input.
    directory = data.get("directory")
    if not directory:
        return SYSTEM
    directory = as_text(directory, 600)
    menu = data.get("menu")
    if menu:
        return """你是语音助手的意图分类器。只从下列一组能力中选一项，无权执行。
只输出一个 JSON 对象，格式为 {"action":"动作名"}。只写 action 这一个字段，不写 target、value、名称、时间、参数或解释。
只有明确指令才选变更。如何操作或能否操作选 explain，否定和不明确的要求选 clarify。
只允许本组动作：""" + as_text(menu, 900)
    return SYSTEM + """
Matemind 与 Mate 的能力索引：""" + directory + """
当用户想查询实际工作、委派或操作时，只输出 {"select":"目录中的英文名"}，由系统按需查出该类工具。询问我会做什么用 {"select":"index"}。
日常对话、解释概念、询问我的运行环境、听不见声音、提建议、创作或纯文本改写时直接自然回答，不输出 JSON，不调用工具。绝不能假称查询过或操作成功。"""


def prompt_for(data):
    audio = {
        "muted": "当前朗读已关，用户可以亲自点喇叭听一次，或打开朗读回答。",
        "voice": "对方用语音问，打开了朗读回答，设备会尝试读出回复。",
        "text": "对方用打字提问，回复显示在屏幕上，可以点喇叭朗读。",
    }[data.get("audio", "text")]
    # Keep the voice instructions stable for the prefix cache. Never cache an utterance.
    style = ""
    if not data.get("menu"):
        style = """
这是通话。用熟人之间的口语，不用 Markdown。听懂上文指的是什么，保留之前的条件，改口按最后一次。只说一个具体的想法，话到点上就停，不要寒暄，缺必要信息才追问。
· 直接给答案，平常用一两个短句，约十几到三十个字。需要细节或写作品时按对方要求。
· 要名字、台词、改写就直接说成品。别自夸或解释。对方嫌普通时，试试一个具体的动作、一句俏皮话，别用常见的词拼起来。
· 对方改口，就按新条件换个思路，别重复之前的答案。
· 问为什么或有什么影响时，说清楚这个选择有什么用。讲一个具体理由，别绕圈子。不要编造谐音、来历或用户的经历。
例如：
对方：想个下雨天的书店招牌。小哈：雨停之前，再读一页。
对方：你怎么想的？小哈：进来躲雨的人，正好有时间翻本书。
对方：出门看展还是在家看书？小哈：去看展吧，展览会结束，书明天还能接着看。
对方：我就半小时。小哈：那看书吧，半小时恐怕连往返都不够。"""
    messages = [{"role": "system", "content": instructions(data) +
                 "\n本轮界面状态（只在问到相关问题时说明）：" + audio + style}]
    history = [] if data.get("menu") else data["history"]
    if not isinstance(history, list) or len(history) > 4:
        raise ValueError("bad history")
    for pair in history:
        messages.append({"role": "user", "content": as_text(pair["question"], 500)})
        messages.append({"role": "assistant", "content": as_text(pair["reply"], 600)})
    messages.append({"role": "user", "content": as_text(data["question"], 500)})
    prompt = tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=True, enable_thinking=False
    )
    # The only reusable prefix ends BEFORE the first user message. Never cache
    # conversation history, a user-provided name, the original question or its answer.
    system, boundary, _ = prompt.partition("<|im_start|>user")
    if not boundary or os.getenv("MATEMIND_COMPANION_CACHE_DISABLED") == "1":
        return prompt, None
    special = tokenizer.bos_token is None or not prompt.startswith(tokenizer.bos_token)
    ids = tokenizer.encode(prompt, add_special_tokens=special)
    prefix = tokenizer.encode(system, add_special_tokens=special)
    if not prefix or len(ids) <= len(prefix) or ids[:len(prefix)] != prefix:
        return prompt, None
    cache = make_prompt_cache(model)
    if not all(isinstance(layer, KVCache) for layer in cache):
        return prompt, None
    for layer, state in zip(cache, prepared(tuple(prefix)), strict=True):
        # The state is sliced to the exact prefix length. Appending allocates
        # a new buffer, so generations cannot mutate a later turn's prefix.
        layer.state = state
    return ids[len(prefix):], cache


@lru_cache(maxsize=4)
def prepared(prefix):
    cache = make_prompt_cache(model)
    model(mx.array([list(prefix)]), cache=cache)
    states = tuple(layer.state for layer in cache)
    mx.eval([tensor for pair in states for tensor in pair])
    return states


def disconnected(conn):
    return bool(select.select([conn], [], [], 0)[0]) and not conn.recv(1, socket.MSG_PEEK)


class Chat(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(4)
        try:
            question = json.loads(self.rfile.readline(24576))
            if disconnected(self.connection):
                return
            prompt, cache = prompt_for(question)
            if disconnected(self.connection):
                return
            pieces = []
            for part in stream_generate(model, tokenizer, prompt=prompt, prompt_cache=cache,
                                        max_tokens=235 if question.get("menu") else 160):
                # A new turn or closing the room cancels the previous generation.
                if disconnected(self.connection):
                    return
                pieces.append(part.text)
            text = "".join(pieces).strip()
            if part.finish_reason == "length":
                cut = max(text.rfind(stop) for stop in "。！？")
                if cut < 0:
                    raise ValueError("incomplete")
                text = text[:cut + 1]
            # Drop a redundant customer-service sign-off, but never replace or invent an answer.
            text = re.sub(r"(?<=[。！？])(?:还)?需要我帮你(?:做点什么|做什么|什么忙)吗？$", "", text)
            if not text or "<think" in text or "</think" in text:
                raise ValueError("invalid reply")
            response = {"text": text}
        except Exception:
            response = {"error": "generation unavailable"}
        try:
            self.wfile.write(json.dumps(response, ensure_ascii=False).encode() + b"\n")
        except OSError:
            pass


if __name__ == "__main__":
    os.umask(0o077)
    parent = SOCKET.parent.stat()
    if parent.st_uid != os.getuid() or stat.S_IMODE(parent.st_mode) & 0o077:
        raise SystemExit("Use a private socket directory (mode 700)")
    if not (MODEL / "model.safetensors").is_file():
        raise SystemExit("Point MATEMIND_COMPANION_MODEL to the local Qwen3-8B-4bit directory")
    model, tokenizer = load(str(MODEL))
    with socketserver.UnixStreamServer(str(SOCKET), Chat) as server:
        print("H01 model ready", flush=True)
        try:
            server.serve_forever()
        finally:
            SOCKET.unlink(missing_ok=True)
