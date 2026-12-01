<p align="center">
  <img src="media/icon.png" alt="Claude Agent Lens icon" width="112" height="112">
</p>

<h1 align="center">Claude Agent Lens</h1>

<p align="center">
  See what every Claude Code agent is doing, right inside VS Code.
</p>

<p align="center">
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/CHANGELOG.md">Version 0.1.0</a>
  &nbsp;&middot;&nbsp;
  Developed by <a href="https://marketplace.visualstudio.com/publishers/AlperEkmekci">Alper Ekmekci</a>
  &nbsp;&middot;&nbsp;
  <a href="https://github.com/Spawnfile/claude-agent-lens/blob/main/LICENSE">MIT License</a>
</p>

<hr>

## The problem

When Claude Code splits a task across several subagents, your terminal shows one long stream of text. You can't easily tell which agent is doing what, which one is stuck, which command failed, or which commit came from whom.

## What it does

Claude Agent Lens puts the whole run on one screen inside VS Code:

- **Agents:** the lead agent and its subagents as a tree, with status and the current step.
- **Activity:** every file read, edit and command, with output and errors.
- **Git:** which agent worked in which worktree, and which commits it made, on a commit graph.

It only reads the logs Claude Code already writes. Nothing leaves your machine, and it never changes your files, Git or agents.

![Claude Agent Lens dashboard](docs/screenshots/overview-live-mock-dark.png)

![Commit graph with agent attribution](docs/screenshots/worktree-commit-graph-dark.png)

## Get started

1. Install **Claude Agent Lens** from the Extensions view, or run `code --install-extension AlperEkmekci.claude-agent-lens`.
2. Open your Git repository and click the Claude Agent Lens icon in the Activity Bar.
3. Run `claude` in the terminal, then choose **Select Live Session**.

Works on Linux and Windows. See [INSTALL.md](INSTALL.md) for other install options and [docs/VALIDATION.md](docs/VALIDATION.md) for known limitations.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Anthropic. Claude is a trademark of Anthropic.
