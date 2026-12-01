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
  <a href="https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens"><img src="https://img.shields.io/badge/VS_Code_Marketplace-v0.1.1-007ACC?style=flat-square" alt="VS Code Marketplace"></a>
  <a href="https://github.com/Spawnfile/claude-agent-lens/actions/workflows/ci.yml"><img src="https://github.com/Spawnfile/claude-agent-lens/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Linux_%7C_Windows-supported-555?style=flat-square" alt="Linux and Windows">
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens">📦 Install</a> •
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/INSTALL.md">📖 Install guide</a> •
  <a href="https://github.com/Spawnfile/claude-agent-lens/issues">🐞 Report an issue</a>
</p>

<p align="center">
  <sub>Version 0.1.1 · Developed by <a href="https://marketplace.visualstudio.com/publishers/AlperEkmekci">Alper Ekmekci</a> · 100% local, read-only, no telemetry</sub>
</p>

---

## 🔍 The problem

When Claude Code splits a task across several subagents, your terminal shows one long stream of text. You can't easily tell which agent is doing what, which one is stuck, which command failed, or which commit came from whom.

Claude Agent Lens is designed for this kind of parallel work, including setups where each agent works in its own Git worktree. Every agent is shown with the worktree it ran in, and a commit is linked to an agent only when that agent's own `git commit` output shows it.

---

## ✨ What it does

| | You see | So you can |
|---|---|---|
| 🤖 **Agents** | The lead agent and its subagents as a tree, with status and current step | Follow parallel work at a glance |
| ⚡ **Activity** | Every file read, edit and command, with output and errors | Find what failed and why |
| 🌿 **Git** | Which agent worked in which worktree and made which commit | Trust changes based on evidence |

![Claude Agent Lens dashboard](docs/screenshots/overview-live-mock-dark.png)

![Commit graph with agent attribution](docs/screenshots/worktree-commit-graph-dark.png)

---

## 🚀 Get started

```sh
code --install-extension AlperEkmekci.claude-agent-lens
```

1. Open your Git repository and click the **Claude Agent Lens** icon in the Activity Bar.
2. Run `claude` in the terminal and give it a task.
3. Choose **Select Live Session**. Agents, activity and commits appear as they happen.

---

## 🔒 Privacy

Claude Agent Lens only reads the logs Claude Code already writes on your machine. It makes no network requests, collects no telemetry, and never changes your files, Git repository or agents.

---

<p align="center">
  <sub><a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/LICENSE">MIT License</a> · Not affiliated with or endorsed by Anthropic. Claude is a trademark of Anthropic.</sub>
</p>
