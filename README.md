<div align="center">

# dsh-local-llm

**Your local llama.cpp models, right inside the model picker.**

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that wires **on-machine llama.cpp language models** into the model list as one extra provider — `local`. The plugin ships **no model at all** (`DEFAULT_CONFIG.models` is empty): you install the ones you want from the settings-page candidate list, then flip the **本地模型** switch next to the model picker — one model installed loads straight away, several pop up a small list to pick from, none tells you to go install one. There is no default and no fallback model: GPU rules judge only the requested model, and if it does not fit the turn ends in an error instead of silently swapping in something else. Unloading is explicit, and the broker state survives DSH restarts in `~/.dsh/local-llm/state.json`.

<a href="https://github.com/KittenSleepwalk/dsh-local-llm/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-amber.svg?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm"><img alt="DSH >= 0.3.0-rc.1" src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1-4d6bfe?style=flat-square"></a>
<img alt="Node >= 20" src="https://img.shields.io/badge/Node-%3E%3D20-339933?style=flat-square">

**English** · [简体中文](./README.zh-CN.md)

</div>

> [!WARNING]
> **Only verified on one machine — not guaranteed to be fully safe.**
>
> - It runs fine on the author's machine, and sandbox verification through [`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate) also passed.
> - But it has **only been tried on that one machine** — never on a second machine, and never on other DSH versions.
> - This plugin spawns local processes and reads/writes VRAM and `~/.dsh/local-llm`, so its risk surface is larger than a pure UI plugin. **Back up `~/.dsh` before installing** (at least the `profiles` folder under it), and roll back the whole directory if anything breaks.
>
> **Install [`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate) first.** It runs every candidate plugin once inside a throwaway sandbox copy (boot, cold restarts, sessions, other plugins, hardware contention) and only lets it reach the host after it passes.
>
> ```bash
> pnpm add github:KittenSleepwalk/dsh-sandbox-gate
> ```

---

## 🚀 Install

```bash
# 1) straight from GitHub (the repository root *is* the package root)
pnpm add github:KittenSleepwalk/dsh-local-llm

# 2) or from a local tarball
pnpm pack    # produces kittensleepwalk-dsh-local-llm-0.5.0.tgz
pnpm add ./kittensleepwalk-dsh-local-llm-0.5.0.tgz
```

This package ships its own `cordis.patch.yml`. After installing, add the package name
`@kittensleepwalk/dsh-local-llm` to `dsh.profile.bundles` in your DSH profile — there is no hand-written
entry to maintain. Restart DSH for it to take effect.

Requirements: Node.js ≥ 20, DSH ≥ 0.3.0-rc.1 (canonical `finish` failure codes, the `aborted` terminal reason, and the four-field `ImageRequestTarget` are provided by that version and later). Placeholders such as `%USERPROFILE%` below are examples — replace them with your own environment.

## ✨ What it does

> Every decision is a threshold rule (`nvidia-smi` + fixed algorithms) — **no large model is called**.

| Capability | Implementation |
| --- | --- |
| Local models in the model list | `provider: local`, one entry per model **you** installed (nothing is built in), `ctx.llm.registerAdapter` + `listModels`; hidden until the service is running |
| Manual service switch | A switch to the left of the model picker (`conversation.input.right`, directly adjacent): left/gray = stopped, right/green = running. In DS Bot's rebuilt composer it automatically moves to the left of the microphone/voice controls as a compact 28px circular icon button, while the regular composer stays unchanged. Starting spawns `llama-server`; stopping kills it. State is written **before** spawn to `state.json` so a new DSH process can probe and adopt a surviving service |
| Port selection | Cold broker port defaults to `18923` (not a common port). If it is taken the plugin tries `+1/-1…` and **persists the new port to `state.json` before listening**. `llama-server` defaults to `127.0.0.1:18971`, configurable in `config.json` |
| Restart safety | DSH boot never spawns llama.cpp. It reads `state.json`, probes `/health` and `/props`; a healthy service whose `model_path` matches a known GGUF is adopted, a dead pid makes the switch gray again |
| GPU gating | Every request samples VRAM / utilisation / occupying processes first and judges **only the model being requested**; not enough → this round finishes as error (shown in the chat, never entering the context). The plugin never swaps in another model: switch to a smaller one yourself, or lower that model's budget |
| Occupying-process hints | `nvidia-smi --query-compute-apps` + process-name mapping, output such as `[game] Delta Force`, `chrome.exe` |
| Manual unload | Flip the switch off (preferred), settings-page button / “Release VRAM” in the session title bar / tool `local_llm_unload` / `POST /admin/unload`. The switch flips gray, `local` leaves the model list, and the next request does **not** auto-start the service |
| Idle unload | Only applies to the legacy auto mode (`manualStart: false`): `idle = clamp(120s + weightsGB × 120s, 120s, 1800s)`. With the manual switch on, the model stays loaded until you switch it off |
| Making way for image generation | `tools/execute` around-hook: local ComfyUI and VRAM would not be enough → unload the language model first, then load it back right after drawing finishes; purely remote rendering is not unloaded |
| Multi-agent | One `llama-server` started with `--parallel 2 --cont-batching`; a FIFO queue reuses one copy of the weights and never opens a second model process |
| Long context | `-c 196608 --parallel 2 -ctk q8_0 -ctv q8_0` → 96k per slot, the KV cache takes only about 7.5 GB |
| Model registration (used by the model itself) | Tools `local_llm_register_model` / `local_llm_download_status`: the model downloads GGUFs itself, resumes broken transfers, verifies sha256 and writes the manifest; the settings page only shows progress cards (no input boxes); `/api/models`, `/api/downloads`, `/api/models/register` |
| No model roles | The manifest is just the list of models you installed — no primary, no fallback, no `role` field (`publicConfig().models[i]` carries `installed: true/false`). Add with `local_llm_register_model` (no `role` argument), remove with `local_llm_remove_model`; removing down to zero models is allowed |
| API review | Hands a local model's answer to a remote large model for review (right/wrong / issue list / corrected answer). The physical switch lives on the settings page (`review.auto`); you can also click the “Review” button under each answer or call the `local_llm_review` tool. Only “question + the whole answer” is sent, in a single turn: no subagents, no tools, no context |
| Model candidates | Six fixed presets in Settings, keyed by “weights + VRAM tier + total context”: Spark 1.7B Q4_K_M 16G 1M / 8G 0.5M, Spark 4B Q5_K_M 16G 0.5M / 8G 0.25M, Spark 4B IQ4_XS 16G 0.5M / 8G 0.25M; install downloads and registers in one click, then turns into a disabled grey “Installed” button. Downloads try Hugging Face first, fall back to hf-mirror, and on total failure show a copyable prompt for the in-session agent |

### Reusing the session title-bar “Release VRAM” button

VRAM is finite, so several plugins (for example a local image-generation plugin) may reuse this button. The page renders at most one visible copy:

- The button uses slot `conversation.session.header.actions` with the fixed id `local-gpu-unload-ks`; reusers must not introduce another id or draw their own button elsewhere. The old id `local-llm-unload` is only recognized for transitional compatibility (no duplicate is added while an old button exists); new code must not use it.
- After declaring the client-module dependency, a reuser can call the exported `mountVramReleaseButton(ctx)` from `@kittensleepwalk/dsh-local-llm/client`, or copy the same checks: consult `ctx.slots.entriesOfSlot()` first and skip registration when a button with the same id already exists; subscribe to slot changes and re-check every 2 seconds while the plugin is alive, so the button is restored when the plugin that owned it is disabled/uninstalled; cancel the subscription, clear the timer and remove its own registration on cleanup.
- If another reusing plugin provided the button first and is later disabled or uninstalled, local-llm takes over and restores it as long as local-llm is still running. If local-llm itself is disabled, the local service and its API stop too, so the button disappearing is expected.
- Shared release bus: `window.__DSH_VRAM_RELEASE__` (`version: 1`) exposes `register(id, handler)` — each plugin registers its own unload handler (`local-llm` for the local language model, `vision-generation` for image/video engines), returning `{ ok, message }`. Clicking the title-bar button calls `bus.release(timeoutMs)`, running all handlers in parallel with a 12-second per-handler timeout and returning `{ ok, results: [{ id, ok, message, error? }] }`; without the bus each plugin falls back to its own endpoint (`POST /dsh-local-llm/api/unload`). The local-llm button shows its own result first and says “部分失败 / partial failure” with the reason when it succeeded but another plugin failed.

## 📊 Measured (RTX 4070 Ti SUPER 16GB / driver 621.01)

| Item | Q5_K_M (example) | IQ4_XS (example) |
| --- | --- | --- |
| Model file | 3,001,768,704 B | 2,376,047,104 B |
| Cold start / warm start | 1765 / 1715 ms | 1345 / 1529 ms |
| VRAM increase (96k/slot + q8_0 KV) | ~7.5 GB | ~7.0 GB |
| Generation speed | 95–109 tok/s | 116–141 tok/s |
| 2 concurrent requests | wall clock ≈ the slower one (continuous batching) | same |

Budget → context measurements (q8_0 KV, parallel 2): 4–5 GB fit neither (Q5_K_M needs at least 6062 MB); 6 GB → Q5_K_M 134400 / IQ4_XS 160256;
8 GB → both hit the 196608 ceiling (Q5_K_M 7574 MB, IQ4_XS 6977 MB). **A 10M-token context would need 142–351 GB of VRAM** (see the table in SKILL 3.5).

The `llama-server` used for these measurements is 0.9.0-dev build 12110 (prebuilt CUDA 12.4 package). Note that newer `--flash-attn` requires a value, so the plugin always writes `-fa on`; `-c` is the **total** context, and with `--parallel 2` each slot gets half.

## 🧰 Install (official `dsh` command)

```powershell
# profile=desktop by default; on a machine that runs web, replace -ProfileName with the actual profile
# first install downloads the official llama.cpp Windows CUDA 12.4 build (~770 MB)
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop

# no NVIDIA GPU / just want it running: install the CPU build (~25 MB)
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -Cpu

# when the runtime (llama.cpp + models) is already under $env:DSH_HOME\local-llm, only wire it up:
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -SkipRuntime

# offline runtime bundle (backend\llama.cpp + backend\models): copy from disk, no network
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -RuntimeSource D:\path\to\backend
```

The script does six things: back up the profile config → download/copy/verify llama.cpp → write the skill files → call
`dsh plugin --profile <name> add <plugin dir>` → check `dsh.profile.bundles` / `compaction-basic` / the default model.

> Downloads come from GitHub Releases. If direct access is slow, set a proxy first:
> `$env:HTTPS_PROXY='http://127.0.0.1:7897'`. You can also run `install-llama.ps1 -Release b13171` alone to
> install/reinstall only the runtime.

`dsh` links the package into the profile and appends the package name to `dsh.profile.bundles` (because `package.json`
declares `dsh.bundle.patch`); `cordis.patch.yml` provides the plugin entry. **Restart DSH** after installing and `local`
shows up in the model picker.

Runtime directory:

```
%DSH_HOME%\local-llm\
  llama.cpp\llama-server.exe     ← extracted from the official release by install-llama.ps1 (with cudart/cublas DLLs)
  models\*.gguf                  ← model files you installed; the plugin ships none and the installer does NOT download them
  config.json                    ← optional, overrides the default config
  logs\llama-server.log          ← log of every load
  backup\<timestamp>\            ← profile-config backup taken before installing
```

## ♻️ Rollback / uninstall

```powershell
# official uninstall + remove the bundle entry + remove the skill files (models and config are kept)
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -ProfileName desktop

# delete the runtime as well
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -ProfileName desktop -PurgeRuntime
```

If an install goes wrong: copy `package.json` and `cordis.patch.yml` from `%USERPROFILE%\.dsh\local-llm\backup\<timestamp>\`
back over the ones in your DSH profile folder (the `profiles/<name>` directory under `%USERPROFILE%`), restart DSH, and you are back to the pre-install state.

> This machine can only run `.exe`: the files above are `.ps1`, so just double-click `install.cmd` / `uninstall.cmd` in the same directory (they call PowerShell internally).

## 📁 Layout

```
plugin/
  package.json           dsh.bundle.patch / dsh.client declarations
  cordis.patch.yml       inserts the local-llm entry
  lib/
    index.js             apply: registers adapter / tools / skill / HTTP / drawing hook
    config.js            default config + loads $DSH_HOME/local-llm/config.json
    gpu.js               nvidia-smi sampling + judgeFits rules + process-name mapping
    llama.js             llama-server child-process lifecycle (stray-process reaping, health status codes)
    service.js           state.json / probe / adoption / port selection / stale-pid cleanup
    broker.js            manual switch, rule decisions, concurrency slots, making way for drawing
    adapter.js           LlmAdapter implementation (OpenAI-compatible SSE parsing)
    api.js               broker resident HTTP + plugin HTTP API
    client.js            settings page + title-bar button (web client bundle)
    skill.js             skill content (reads SKILL.md)
    vram.js              VRAM budget → context (calls llama-fit-params, linear solve + 256 alignment)
    registry.js          model registration/download (redirects, Range resume, sha256, id-based upsert)
    candidates.js        six fixed model presets + install specs / prompts
  tests/                 node:test unit tests
  tests-live/            on-hardware integration scripts (broker-live / budget-live / api-live)
  SKILL.md               user manual (also installed to ~/.dsh/skills/dsh-local-llm/)
  install.ps1/.cmd       install and rollback backup
  install-llama.ps1      download the official llama.cpp Windows build (CUDA 12.4 / CPU)
  uninstall.ps1/.cmd     uninstall
```

## 🧪 Development and testing

```bash
cd plugin
node --test tests/*.test.mjs
node tests-live/broker-live.mjs  # on hardware: load / concurrency / idle unload / VRAM release
node tests-live/broker-live.mjs gate   # on hardware: rule verdict text when VRAM is insufficient
node tests-live/budget-live.mjs  # on hardware: budget → ctx → the -c handed to llama-server (does not actually take VRAM)
node tests-live/api-live.mjs     # on hardware: the two HTTP routes /plan and /apply
node tests-live/registry-live.mjs # on hardware: run a registration pass with a GGUF already on the machine (does not write the real config)
node tests-live/fake-review-server.mjs  # local fake remote model (OpenAI SSE), used for on-hardware review verification
```

The end-to-end sandbox record is in `../docs/sandbox-test.md`.

## 📄 License

[MIT](./LICENSE) © 2026 KittenSleepwalk
