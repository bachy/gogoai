# <img src="docs/icon.png" width="48" align="top" alt=""> gogoai

**Review your go games with an AI coach that checks everything it says.** English · [Français](README.fr.md) · [Website](https://bachy.github.io/gogoai/)

gogoai runs on your computer. An LLM coach talks with you on the left, the board is on the right, and every reading the
coach gives is verified with [KataGo](https://github.com/lightvector/KataGo), also running locally.

![The coach shows a key moment on the board: the better move, with the groups it talks about marked](docs/review.webp)

## What it does

- **One moment at a time.** The coach shows a position, marks the stones it talks about, plays the better move and
  explains it in plain words, for your level.
- **Ideas of its own.** The coach starts from its own ideas, tests them silently with KataGo, and shows the clearest one
  with its cost in points. A setting goes from *classic* (explains KataGo's moves) to *bold*.
- **No made-up readings.** Go is easy to get wrong for an LLM, so the coach has tools: KataGo analysis, group status,
  sente value, exact ladder reading, eye shapes and false eyes, and the OGS joseki database.
- **Your OGS games, analysed in the background.** Enter your username: games are listed, downloaded and analysed one
  after the other, and new ones arrive on their own. The biggest losses of each game become its key moments.
- **Every variation is kept.** The coach's variations and your own trials go into a tree with stable labels (V2, V2a…).
  Click "V2.3" or "move 37" in the chat to see that position again.
- **Patterns across games.** A general conversation covers all your games, and the coach keeps notes on your play that
  you can read and edit.
- **One or two coaches.** Claude, and optionally Mistral Vibe for a second opinion: `@claude`, `@vibe`, `@all`.
- **English and French**, for the interface and for the coach. [Adding a language](#adding-a-language) takes one file.

![All OGS games, with the state of their analysis and the key moments of the open game](docs/games.webp)

## What you need

| | |
|---|---|
| **Linux** | the only system it has been tested on; macOS may work, Windows probably needs WSL |
| **Node.js** 20.11 or later | |
| **[KataGo](https://github.com/lightvector/KataGo/releases)** 1.13 or later | with a GPU version if you can: on a CPU, analysing a whole game takes very long |
| **[Claude Code](https://claude.com/claude-code)** | installed and signed in. The coach uses your own account and its limits; a review message uses several tool calls |
| **Chromium or Chrome** | optional, for a window without an address bar |
| **Mistral Vibe** 3.2 or later | optional, second coach, signed in with `vibe --setup` |

## Install

```bash
git clone https://github.com/bachy/gogoai.git
cd gogoai
npm install
scripts/get-network.sh      # KataGo network, 98 MB
bin/gogoai                  # starts the server and opens the window
```

On first launch the settings open: enter your OGS username and check that KataGo is found. Then open a game from the
**Games** tab. When its analysis is finished, ask the coach for a review, or turn on **Automatic review** in the
settings to have it start on its own.

`scripts/install-desktop.sh` adds gogoai to your applications menu. Closing the window stops the server.

## Settings

Everything is behind the ⚙ button: language, OGS account, automatic analysis of new and of old games, your level and what you want to work on, how creative the coach is, KataGo program,
network and number of visits, coach and models.

![The settings panel](docs/settings.webp)

They are saved in `config.local.json`, which git ignores. A few more options exist only in that file; the full list
with default values is in [`server/config.ts`](server/config.ts) (port, board size analysed in the background, time
limits…).

**How long does an analysis take?** With the default 100 visits per move, a 260-move game takes about 10 minutes on a
GTX 1660 Ti laptop. Lower the visits for a slower GPU.

**KataGo gives NaN or strange results?** The provided `katago/analysis.cfg` turns FP16 off, because it fails on GTX 16xx
cards. On a recent GPU, setting `useFP16` to `auto` makes it faster.

## What leaves your computer

- **OGS** receives requests for the public games of the username you entered, and for joseki positions.
- **Anthropic** (and **Mistral** if you use Vibe) receive your messages, the positions discussed and the notes about your
  play, through the command-line tool you signed in to.
- Nothing else. The server only listens on `127.0.0.1`. Games, analyses, conversations and notes stay in `data/`.

## Using it

| | |
|---|---|
| ↑ ↓ | previous or next move (Shift: 10 moves) |
| ← → | go from one branch of the tree to the next |
| Home, End, Escape | start, end, back to the game |
| Click on the board | shows a point to the coach; in **Trial** mode, plays a stone |
| **AI moves** | KataGo's candidate moves and the points they lose; hover one to see what follows |
| **Territory** | who controls what; a square on a stone means it is dead |

Some questions to try: "why is this group dead?", "where did I leave the joseki?", "if they ignore this move, how much do
I gain?", "which mistake do I repeat most in my last ten games?",
"show me something else", "is there a beautiful move in this game?"

KataGo's status and variations are strong estimates, not proofs. When a line contradicts the estimate, the coach is told
so and says it.

## Adding a language

1. Copy [`shared/locales/en.ts`](shared/locales/en.ts) and translate the texts. Keep the `{parameters}`, and `||` between
   singular and plural.
2. Add it to `LOCALES` in [`shared/i18n.ts`](shared/i18n.ts).
3. Run `npm test`, which checks that nothing is missing.

The coach then answers in that language: its instructions and tools stay in English.

## Development

```bash
npm run dev          # server and Vite with reload, on http://127.0.0.1:5173
npm test             # tests, no GPU or network needed
npm run typecheck
```

The server is Node and TypeScript (`server/`), the front end Preact and Shudan (`web/`), and what they share is in
`shared/`. The coach's instructions are in [`prompts/`](prompts/). Code comments are in French; the
[French README](README.fr.md#architecture) describes the architecture in detail.

To try a separate instance without touching your data, set `GOGOAI_DATA`, `GOGOAI_CONFIG` and `GOGOAI_PORT`.

## License and credits

gogoai is free software under the [GNU GPL, version 3](LICENSE).

The look of the board and the move quality thresholds come from the [goban](https://github.com/online-go/goban) library
of Online-Go.com, under the [Apache 2.0 license](licences/goban-apache-2.0.txt). The board is drawn by
[Shudan](https://github.com/SabakiHQ/Shudan). gogoai is not affiliated with OGS, KataGo, Anthropic or Mistral.
