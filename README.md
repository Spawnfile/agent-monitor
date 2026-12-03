<h1 align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens">
    <img src="media/icon.png" height="96" alt="Claude Agent Lens icon">
    <br>
    Claude Agent Lens
  </a>
</h1>

<p align="center">
  <strong>See what every Claude Code agent is doing, right inside VS Code</strong><br>
  <sub>Agents, commands and commits from your Claude Code CLI sessions, on one screen</sub>
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens"><img src="https://img.shields.io/badge/VS_Code_Marketplace-v0.2.0-007ACC?style=flat-square" alt="VS Code Marketplace"></a>
  <a href="https://github.com/Spawnfile/claude-agent-lens/actions/workflows/ci.yml"><img src="https://github.com/Spawnfile/claude-agent-lens/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Linux_%7C_Windows-supported-555?style=flat-square" alt="Linux and Windows">
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens">📦 Install</a> •
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/INSTALL.md">📖 Install guide</a> •
  <a href="https://github.com/Spawnfile/claude-agent-lens/issues">🐞 Report an issue</a> •
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/CONTRIBUTING.md">🤝 Contribute</a>
</p>

<p align="center">
  <sub>Version 0.2.0 · Developed by <a href="https://marketplace.visualstudio.com/publishers/AlperEkmekci">Alper Ekmekci</a> · 100% local, read-only, no telemetry</sub>
</p>

---

## 🔍 The problem

When Claude Code splits a task across several subagents, or you run several sessions at once, your terminals show long streams of text. You can't easily tell which agent is doing what, which one is stuck, which command failed, or which commit came from whom.

Claude Agent Lens is designed for this kind of parallel work, including setups where each agent works in its own Git worktree. Every agent is shown with the worktree it ran in, and a commit is linked to an agent only when the output of that agent's own command shows its hash.

---

## ✨ What it does

| | You see | So you can |
|---|---|---|
| 🗂️ **Sessions** | Every Claude Code session in the workspace on one board, each with its agents and latest commits | Watch parallel sessions side by side |
| 🤖 **Agents** | The lead agent, its subagents, their commands and commits as a live graph | Follow who does what, as it happens |
| 🔎 **Details** | The task an agent was given, each command with its output and exit code | Find what failed and why |
| 🌿 **Git** | The worktrees a session committed to, and which agent made each commit | Trust changes based on evidence |
| 🧩 **Layout** | Panels you drag, resize, fold and add per session | Keep exactly the views you need |

![Several sessions on one board](docs/screenshots/readme-board.png)

![Agent graph with the task behind a commit](docs/screenshots/readme-graph.png)

![Two sessions side by side](docs/screenshots/readme-compare.png)

---

## 🚀 Get started

```sh
code --install-extension AlperEkmekci.claude-agent-lens
```

1. Open your Git repository and click the **Claude Agent Lens** icon in the Activity Bar.
2. Run `claude` in the terminal and give it a task.
3. Open the dashboard. The session appears on its own; add sessions from other folders with **Track Session…**.
4. Use **Customize** or drag panel tabs to arrange the view.

---

## 🔒 Privacy

Claude Agent Lens only reads the logs Claude Code already writes on your machine. It makes no network requests, collects no telemetry, and never changes your files, Git repository or agents.

---

<p align="center">
  <sub><a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/LICENSE">MIT License</a> · Not affiliated with or endorsed by Anthropic. Claude is a trademark of Anthropic.</sub>
</p>
