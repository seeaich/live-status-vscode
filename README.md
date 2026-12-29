# Live Status for VS Code

A side panel for VS Code that shows which AI agents are working, on what, for how long, and how many tokens they use. It covers Claude Code, Codex and Gemini in one place.

![The panel with icons, and the same panel with characters](images/live-status.png)

*Example data. A community project, not made by Anthropic, OpenAI or Google.*

## Thank you

This is a VS Code version of **[Claude Live Status](https://github.com/kromminga15-prog/Claude-Live-Status)** by **Cyberbot** ([@kromminga15-prog](https://github.com/kromminga15-prog)). The idea, the cards, the figures and a good part of the drawing code are theirs, shared under the MIT licence. Thank you for making something this good and letting others build on it.

If you use the Claude desktop app, get the original. This version is for people who work in VS Code and also run Codex or Gemini.

Thanks also to samyin999 for [busy-clawd](https://github.com/samyin999/busy-clawd), and to CodeZeno for the [Claude Code Usage Monitor](https://github.com/CodeZeno/Claude-Code-Usage-Monitor).

## Install

1. Download `claude-live-status.vsix` from the [latest release](https://github.com/seeaich/live-status-vscode/releases/latest).
2. In VS Code open the Extensions view, click `...` at its top right, choose **Install from VSIX** and pick the file.

It opens in the right-hand sidebar. To move it, drag its tab to the left-hand bar.

It needs VS Code 1.106 or newer. It is built and used on Windows; macOS and Linux are not tested yet.

## What it shows

| Card | What is on it |
|---|---|
| **LLMs** | One box each for Claude, Codex and Gemini: how many are working here, or in which other project, and how much of the plan is used. The switch beside the title picks one line, three boxes, or every limit with its reset. |
| **Agents** | When to come back, if Claude gave a time (see [below](#when-to-come-back-optional)). Every working Claude chat, its subagents, and Codex and Gemini runs, grouped under their LLM. Each has its task, current step, tokens, clock and time left. The colour tells the job, whichever LLM does it. Click one for its last steps and report. |
| **Project** | How far your plan is, in its own words. Click for all phases. |
| **Waiting for you** | Only there when your plan says something waits for you. |
| **Suggestions** | `SUGGESTION:` lines in agents' reports. Click to review them. |
| **Project picture** | The 12 newest pictures in the folder. |

- The button beside the bell switches between icons and characters.
- The bell turns the tones on; they are off at first.
- Point at a card for the arrows that move it up or down.
- The globe in the panel's title bar switches between this folder and all projects.
- The greys come from your VS Code theme. Amber always means something needs you or a limit is getting close.

![In a light theme, and as narrow as it gets](images/light-and-narrow.png)

## Tokens

**The panel itself uses none.** It reads files that Claude Code, Codex and Gemini already write, and has no code that could ask an LLM or reach the network. [A test](test/tokens.test.ts) checks that on every build.

**What each agent shows** is the text that was new to the model plus the text it wrote. Text it went over again from its cache is left out, because it counts for far less and would drown the rest; click an agent to see it. A chat counts from the last thing you asked it to do, a subagent or a Codex or Gemini run counts for its whole task. A `+` means the beginning of a very long run was not read, so it used more than that.

The number beside an LLM's name is what all its agents used for the current task, with those that are done.

## Your plan (optional)

Put a file `docs/roadmap.json` into your project, in the same format as in [Claude Live Status](https://github.com/kromminga15-prog/Claude-Live-Status#your-road-map). Or use `build-status/plan-data.js`, which can also say things in words and list what waits for you:

```js
window.PLAN = {
  "project": "Example recipe app",
  "say": "The recipe pages are nearly finished. The search is under way.",
  "now": "Search",
  "next": "Launch",
  "waiting": ["Approve the new logo"],
  "phases": [
    { "name": "Setup", "status": "done", "steps": [{ "text": "Create the project", "status": "done" }] },
    { "name": "Search", "status": "current", "steps": [{ "text": "Filter bar", "status": "doing" }, { "text": "Tests", "status": "todo" }] },
    { "name": "Launch", "status": "later", "steps": [] }
  ]
};
```

It is read as data and never run. Ask Claude to keep it up to date as it works; that costs a few tokens, unlike the panel.

## When to come back (optional)

So you can walk away: the Agents card says "Back around 9:45 am", how many minutes that is and what is left, and the status bar at the bottom says it too. It is your computer's own time. With several chats at work it goes by the last one, or says "1 of 2 back 9:45 am" if one gave no time, and it turns to "Running over", with by how much, when the time has passed.

The time comes from Claude, because the panel cannot know it: how long earlier jobs took was off by about three times when tried on past chats. Add this to `CLAUDE.md`; it costs a few tokens each time:

```text
On any job likely to take over 3 minutes, end the description of a shell call with
[ETA <minutes> min: <what is left, at most 8 words>] as soon as the plan is clear, and again at each milestone or when it
changes by more than a quarter. Count tests, waiting and subagents. If unsure, give the longer time. If you will need me
before the end, give the time to that point and say so, such as [ETA 10 min: then your OK on the export]. Put this rule
in the task of every subagent.
```

It is Claude's own estimate, and often a little short, so treat it as rough. Codex and Gemini runs give no time of their own.

## Better progress from subagents (optional)

Time left is an estimate from how long earlier agents took. For real percentages and suggestions, add this to `CLAUDE.md`. It costs a few tokens for each agent:

```text
When you start a subagent, add to its task: "Before your first tool call, and when clearly further along, write a line
STATUS: <percent> % | <what you are doing, at most 8 words>. At the end of your report put up to 3 optional next steps,
each on its own line as SUGGESTION: <one sentence>. Leave these out if a fixed output format is asked for."
```

## Good to know

- It only reads files on your computer. It sends nothing anywhere, reads no logins and changes no settings but its own look.
- Usage comes from the limits Claude Code and Codex last saved, or from the [Claude Code Usage Monitor](https://github.com/CodeZeno/Claude-Code-Usage-Monitor)'s copy if that is newer. Gemini saves no limits itself, so its bars need the Usage Monitor running with Antigravity switched on. Without it only Gemini's runs are counted.
- Gemini is read from Antigravity and its command line, `agy`.
- The files it reads are the tools' own and undocumented, so an update to one of them can break a card until this is adjusted.
- "Needs your OK" relies on Claude's session status, or on the Claude Notifier hook where it is installed.
- A Claude chat belongs to a window when it was opened in that folder, or has changed files or run commands there during its current task. A Codex or Gemini run belongs to a window when it ran inside that folder, or a Claude chat there started it.

## Build it yourself

```powershell
npm install
npm run package
code --install-extension dist/claude-live-status.vsix --force
```

## Licence

[MIT](LICENSE), as the original. The drawings are from Claude Live Status and busy-clawd, and JSON5 reads the plan; their licences are in [licenses](licenses). Tones: "100 CC0 SFX" by rubberduck (CC0).
