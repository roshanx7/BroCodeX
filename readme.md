# BroCodeX

A sandboxed AI coding agent for your terminal. Point it at a project, tell it
what to build or change, and review everything it did as a diff before a single
line touches your real files.

You bring your own API key (Gemini, OpenAI, Groq or OpenRouter).

## Requirements

- **Node.js 22+**
- **Docker**, installed and running (the agent's commands run inside a container)
- **git** (used to work out exactly what the agent changed)

## Install

```bash
npm install -g brocodex
```

## Quick start

```bash
cd my-project
brocodex
```

On the first run BroCodeX will:

1. **Ask for a provider, your API key and the exact model id.** It sends one
   tiny test message so a wrong key or a mistyped model id is caught right away.
2. **Offer to build the sandbox image** (a one-time Docker build, a minute or two).

Then you're in a chat prompt. Type a question, or switch to `/agent` and ask it
to do something:

```
agent ❯ build a landing page for a coffee shop, with a menu section
```

When you type `/exit`, you see the diff of everything the agent changed and
choose whether to apply it to your real project. The default is **no**.

## Commands

| In the chat prompt | What it does |
| --- | --- |
| `/chat` | Talk only. No file access, no tools. |
| `/agent` | Let the agent read and write files and run commands in the sandbox. |
| `/preview` | Serve the sandbox copy on a local port so you can open it in a browser. |
| `/setup` | Change provider, API key or model id. Resets the conversation. |
| `/help` | List commands. |
| `/exit` | Review the diff, then apply or discard it. |

| Flag | What it does |
| --- | --- |
| `--setup` | Run the setup wizard at startup. |
| `--rebuild-image` | Rebuild the Docker sandbox image, then exit. |
| `--version`, `--help` | What they say. |

## How the sandbox works

- The agent never touches your project directly. BroCodeX copies it to a
  temporary folder (skipping `.git`, `node_modules` and `.env`) and mounts only
  that copy into a Docker container.
- The container has **no network** by default. It is only connected while the
  `install_packages` tool is running, then cut off again.
- The container drops all Linux capabilities, blocks privilege escalation and is
  limited to 2 GB of memory, 2 CPUs and 256 processes.
- Commands the agent runs must pass an allow-list policy (specific programs with
  checked arguments, relative paths only).
- Your real project changes only if you answer `y` at the end, and then only
  with the diff you just reviewed.

### What this does not protect you from

- **Your code is sent to your AI provider.** In `/agent` mode, the files the
  agent reads and the command output it sees are part of the prompts sent to the
  provider you chose. Don't use it on code you aren't allowed to share with them.
- **Docker isn't a perfect wall.** The container is hardened, but a container
  escape is not impossible. Don't run it on untrusted projects you wouldn't
  otherwise open.
- **Review the diff.** Generated code can be wrong or insecure. Applying it is
  your decision.

## Where your API key is stored

The setup wizard saves your settings in `~/.brocodex/config.json`, in plain
text, readable only by your user (mode 600). It is kept outside your project so
it never ends up in the sandbox copy or the diff. Set `BROCODEX_CONFIG_DIR` to
use another folder.


## Troubleshooting

**"Docker isn't available"**: start Docker Desktop (macOS/Windows) or the Docker
service (Linux) and try again.

**"Test failed" in the wizard**: the message comes from your provider. Usually it
is a mistyped model id (copy it exactly from the provider's model list) or a key
for a different provider. You can retry or save anyway.

**Sandbox image is missing or outdated**: run `brocodex --rebuild-image`.

## Development

```bash
pnpm install
pnpm dev          # run from source
pnpm typecheck
pnpm build        # bundles to dist/index.js
```

## License

MIT
