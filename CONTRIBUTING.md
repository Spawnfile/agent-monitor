# Contribution Guidelines

Thank you for your interest in contributing to Claude Agent Lens!

## How to Contribute

The easiest way to help is to **use the extension and tell us what you see**:

1. Install [Claude Agent Lens](https://marketplace.visualstudio.com/items?itemName=AlperEkmekci.claude-agent-lens)
2. Run a Claude Code session with a few subagents
3. [Open an issue](https://github.com/Spawnfile/claude-agent-lens/issues) with what worked, what was wrong and a
   screenshot

Include your OS, VS Code version and Claude Code version. Remove paths, prompts or output you don't want to share.

## Code Guidelines

When changing code:

- **Run the checks**: `npm ci`, then `npx tsc --noEmit` and `npx vitest run` must pass
- **Add a test**: every bug fix and feature comes with a unit test
- **Keep it read-only**: the extension never writes files, runs Git commands that change state, or sends data
  over the network
- **Link only on evidence**: a commit is attributed to an agent only when that agent's own output shows its hash
- **Support Windows**: compare paths case-insensitively, accept `\` and `/`, and spawn `git` without a shell

## Direct Contributions

For bug fixes, documentation improvements or new features:

1. Fork the repository
2. Create a branch for your changes
3. Submit a pull request with a descriptive title and explanation; add a screenshot for UI changes

## Questions & Issue Policy

Open an issue if you have questions about contributing.

**Important:** This repository is for Claude Agent Lens only.
- Do **not** post advertisements.
- Off-topic issues will be closed.
