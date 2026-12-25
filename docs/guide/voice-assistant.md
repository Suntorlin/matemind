# Voice Assistant

Talk to Xiaoha, your overseer, in the browser. It listens, answers in Chinese, and asks your employees' records for facts. Voice is optional.

## How it works

```
Browser ── audio ──► Gemini Live (listens and speaks)
                          │ one question
                          ▼
                     Matemind hub ──► the Xiaoha employee session (reads the work, writes the answer)
```

- Gemini Live hears your voice. Google gets your audio and the one sentence that Xiaoha says.
- The work records stay in Matemind. The answer on the screen can be longer than the spoken one.

## Before you start

- A [Gemini API key](https://ai.google.dev/gemini-api/docs/api-key). Google can charge you for it.
- A working hub, a machine that is online, and a Claude account in Settings → Account.
- HTTPS or `localhost`. Browsers do not open the microphone on other addresses.

## Setup

1. Write the key to a private file. Keep the file outside the repository.

   ```bash
   printf '{"key":"%s"}' "your-gemini-api-key" > ~/.matemind/gemini.json
   chmod 600 ~/.matemind/gemini.json
   ```

2. Find the ID of Xiaoha. Open Employees → Xiaoha. The ID is the last part of the address: `/staff/<id>`.

3. Start the hub with both settings.

   ```bash
   export MATEMIND_VOICE_GEMINI_KEY_FILE="$HOME/.matemind/gemini.json"
   export MATEMIND_VOICE_BRAIN_EMPLOYEE="<id>"
   matemind hub
   ```

Without a key or an ID, the voice room stays closed.

## Use it

1. Open `/companion` and allow the microphone.
2. Ask, for example, 「现在有什么事等我处理」.
3. Press 「结束对话」 to stop. The microphone closes. It also closes after 30 minutes of silence.

The button 「看着我」 opens the camera. The picture stays in your browser. It is not uploaded or stored.

## Troubleshooting

| Problem | What to check |
|---|---|
| The room says it is not open | The key file and the employee ID. The hub reads the key file once, so restart the hub after a change. |
| No microphone | The browser permission, and HTTPS. |
| Slow answers | Xiaoha reads the real records. One question can take up to 150 seconds. |

## For developers

The code and its rules are in [`web/src/companion/README.md`](https://github.com/Suntorlin/matemind/blob/main/web/src/companion/README.md) (in Chinese).
