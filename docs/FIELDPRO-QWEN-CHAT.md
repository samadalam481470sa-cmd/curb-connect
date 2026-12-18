# FieldPro in-app Qwen chat

Signed-in users with Search access can open **Chat** in the app header. Qwen is the default engine. It does not read saved project data, browse the web, or execute actions from its output. Chat history is in page memory and the last eight chat turns go to the configured model server; don't paste secrets or data that shouldn't leave your device.

Type **Open invoices**, **Open roofing**, **Open house builder**, **Open job leads**, or **Set curb length to 28 feet**. App controls still work without inference. They come only from a narrow list of explicit user commands, never from model text. Navigation respects the active role and workspace flags. For a curb draft the app shows old and proposed values, waits for a loaded/saved draft and a click on **Apply to draft**, then uses the existing revision-aware autosave. It won't apply this shortcut to a draft with depth evidence; review those measurements in the tool. It never issues quotes, dispatches jobs, sends mail, or makes payments.

## Run the model

Use the [Apache-2.0 Qwen2.5-7B-Instruct weights](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct). For a local Ollama development host:

```sh
ollama serve  # in another terminal, only if not already running
ollama pull qwen2.5:7b-instruct
```

Set these on the **API server**, not the web app:

```dotenv
QWEN_CHAT_BASE_URL=http://127.0.0.1:11434/v1
QWEN_CHAT_MODEL=qwen2.5:7b-instruct
```

In hosting, use a server-reachable OpenAI-compatible inference endpoint behind TLS and authentication (the existing `infra/home-ai` authenticated proxy works with a compatible Ollama model). Put its bearer token in `QWEN_CHAT_API_KEY` as a server-only secret. Hosted loopback refers to the hosting service, not your PC. Do not expose raw Ollama to the internet. Start with authorized synthetic inputs and a disposable FieldPro database. Chat requests and private curb draft saves do not trigger Vercel’s post-request job runner; other mutations and the separate scheduler are unchanged. If Qwen is unconfigured or unreachable, the UI says so. Qwen requests never fall back to another provider; the old FieldPro assistant is an explicit selection.
