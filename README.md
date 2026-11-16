<div align="center">

# dsh-local-llm

**Your local llama.cpp models, right inside the model picker.**

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that wires **on-machine llama.cpp language models** into the model list as one extra provider — `local`: a resident broker is started when DSH boots (`127.0.0.1:18923`), GPU rules pick the default model or a fallback, the model is unloaded when idle and loaded back when needed.

<a href="https://github.com/KittenSleepwalk/dsh-local-llm/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/KittenSleepwalk/dsh-local-llm?style=flat-square"></a>
<a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-amber.svg?style=flat-square"></a>
<a href="https://github.com/KittenSleepwalk/dsh-local-llm"><img alt="DSH >= 0.2.0-rc.1" src="https://img.shields.io/badge/DSH-%3E%3D0.2.0--rc.1-4d6bfe?style=flat-square"></a>
<img alt="Node >= 20" src="https://img.shields.io/badge/Node-%3E%3D20-339933?style=flat-square">

**English** · [简体中文](./README.zh-CN.md)

</div>

> [!WARNING]
> **Only verified on one machine — not guaranteed to be fully safe.**
>
> - It runs fine on the author's machine, and sandbox verification through [`@kittensleepwalk/dsh-sandbox-gate`](https://github.com/KittenSleepwalk/dsh-sandbox-gate) also passed.
> - But it has **only been tried on that one machine** — never on a second machine, and never on other DSH versions.
> - This plugin spawns local processes and reads/writes VRAM and `~/.dsh/local-llm`, so its risk surface is larger than a pure UI plugin. **Back up `~/.dsh` before installing** (at least `~/.dsh/profiles/<your-profile>`), and roll back the whole directory if anything breaks.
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
pnpm pack    # produces kittensleepwalk-dsh-local-llm-0.4.2.tgz
pnpm add ./kittensleepwalk-dsh-local-llm-0.4.2.tgz
```

This package ships its own `cordis.patch.yml`. After installing, add the package name
`@kittensleepwalk/dsh-local-llm` to `dsh.profile.bundles` in your DSH profile — there is no hand-written
entry to maintain. Restart DSH for it to take effect.

Requirements: Node.js ≥ 20, DSH ≥ 0.2.0-rc.1. Placeholders such as `%USERPROFILE%` below are examples — replace them with your own environment.

## ✨ What it does

> Every decision is a threshold rule (`nvidia-smi` + fixed algorithms) — **no large model is called**.

| Capability | Implementation |
| --- | --- |
| Local models in the model list | `provider: local`, models `spark-4b-q5km` (default) / `spark-4b-iq4xs` (fallback), `ctx.llm.registerAdapter` + `listModels` |
| Ready at startup | On plugin load the broker listens on `127.0.0.1:18923`; the first request spawns `llama-server` on demand (`127.0.0.1:18924`). Both ports are configurable in `config.json` |
| GPU gating | Every request samples VRAM / utilisation / occupying processes first; not enough → switch to the fallback in ascending VRAM order (a fallback set can hold several models and change at any time); still not enough → this round finishes as error (shown in the chat, never entering the context) |
| Occupying-process hints | `nvidia-smi --query-compute-apps` + process-name mapping, output such as `[game] Delta Force`, `chrome.exe` |
| Idle unload | `idle = clamp(120s + weightsGB × 120s, 120s, 1800s)` — the bigger the model, the longer it stays |
| Manual unload | Settings-page button / “Release VRAM” in the session title bar / tool `local_llm_unload` / `POST /admin/unload` |
| Making way for image generation | `tools/execute` around-hook: local ComfyUI and VRAM would not be enough → unload the language model first, then load it back right after drawing finishes; purely remote rendering is not unloaded |
| Multi-agent | One `llama-server` started with `--parallel 2 --cont-batching`; a FIFO queue reuses one copy of the weights and never opens a second model process |
| Long context | `-c 196608 --parallel 2 -ctk q8_0 -ctv q8_0` → 96k per slot, the KV cache takes only about 7.5 GB |
| Model registration (used by the model itself) | Tools `local_llm_register_model` / `local_llm_download_status`: the model downloads GGUFs itself, resumes broken transfers, verifies sha256 and writes the manifest; the settings page only shows progress cards (no input boxes); `/api/models`, `/api/downloads`, `/api/models/register` |
| Model roles | No more “primary model” label — only “fallback models”; the fallback set may change dynamically: add with `local_llm_register_model role=fallback`, remove with `local_llm_remove_model` |
| API review | Hands a local model's answer to a remote large model for review (right/wrong / issue list / corrected answer). The physical switch lives on the settings page (`review.auto`); you can also click the “Review” button under each answer or call the `local_llm_review` tool. Only “question + the whole answer” is sent, in a single turn: no subagents, no tools, no context |
| VRAM budget → context | **One budget per model**: enter “how much VRAM this model may use” and `llama-fit-params.exe` solves the ctx upper bound (weights + KV + compute); one row per model on the settings page / tool `local_llm_set_budget {modelId,budgetMb}` / `POST /api/apply`; if it does not fit, it reports exactly “how many MB are needed at minimum”, and a model that is not loaded only stores the value |

## 📊 Measured (RTX 4070 Ti SUPER 16GB / driver 621.01)

| Item | Default model Q5_K_M | Fallback IQ4_XS |
| --- | --- | --- |
| Model file | 3,001,768,704 B | 2,376,047,104 B |
| Cold start / warm start | 1765 / 1715 ms | 1345 / 1529 ms |
| VRAM increase (96k/slot + q8_0 KV) | ~7.5 GB | ~7.0 GB |
| Generation speed | 95–109 tok/s | 116–141 tok/s |
| 2 concurrent requests | wall clock ≈ the slower one (continuous batching) | same |

Budget → context measurements (q8_0 KV, parallel 2): 4–5 GB fit neither (the primary model needs at least 6062 MB); 6 GB → primary 134400 / fallback 160256;
8 GB → both hit the 196608 ceiling (primary 7574 MB, fallback 6977 MB). **A 10M-token context would need 142–351 GB of VRAM** (see the table in SKILL 3.5).

The `llama-server` used for these measurements is 0.9.0-dev build 12110 (prebuilt CUDA 12.4 package). Note that newer `--flash-attn` requires a value, so the plugin always writes `-fa on`; `-c` is the **total** context, and with `--parallel 2` each slot gets half.

## 🧰 Install (official `dsh` command)

```powershell
# profile=desktop by default; on a machine that runs web, replace -ProfileName with the actual profile
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop

# when the runtime (llama.cpp + models) is already under %USERPROFILE%\.dsh\local-llm, only wire it up:
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileName desktop -SkipRuntime
```

The script does five things: back up the profile config → copy/verify the runtime → write the skill files → call
`dsh plugin --profile <name> add <plugin dir>` → check `dsh.profile.bundles` / `compaction-basic` / the default model.

`dsh` links the package into the profile and appends the package name to `dsh.profile.bundles` (because `package.json`
declares `dsh.bundle.patch`); `cordis.patch.yml` provides the plugin entry. **Restart DSH** after installing and `local`
shows up in the model picker.

Runtime directory:

```
%USERPROFILE%\.dsh\local-llm\
  llama.cpp\llama-server.exe     ← copied from local-llm\backend (with cudart/cublas DLLs)
  models\*.gguf                  ← the two GGUFs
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
back over the ones in `%USERPROFILE%\.dsh\profiles\<name>\`, restart DSH, and you are back to the pre-install state.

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
    broker.js            rule decisions, idle unload, concurrency slots, making way for drawing
    adapter.js           LlmAdapter implementation (OpenAI-compatible SSE parsing)
    api.js               broker resident HTTP + plugin HTTP API
    client.js            settings page + title-bar button (web client bundle)
    skill.js             skill content (reads SKILL.md)
    vram.js              VRAM budget → context (calls llama-fit-params, linear solve + 256 alignment)
    registry.js          model registration/download (redirects, Range resume, sha256, role replacement)
  tests/                 node:test unit tests (82 cases)
  tests-live/            on-hardware integration scripts (broker-live / budget-live / api-live)
  SKILL.md               user manual (also installed to ~/.dsh/skills/dsh-local-llm/)
  install.ps1/.cmd       install and rollback backup
  uninstall.ps1/.cmd     uninstall
```

## 🧪 Development and testing

```bash
cd plugin
node --test tests/*.test.mjs     # 82 pass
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
