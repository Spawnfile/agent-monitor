# Install

Claude Agent Lens works on desktop VS Code 1.90 or newer on Linux and Windows.
You need `git` on your `PATH` and the Claude Code CLI installed. Node.js is only needed to build from source.

## 1. From the Marketplace (recommended)

In VS Code open the **Extensions** view (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>), search for
**Claude Agent Lens** and click **Install**. Or from a terminal (Linux and Windows):

```sh
code --install-extension AlperEkmekci.claude-agent-lens
```

Updates arrive automatically through the Marketplace.

## 2. From a VSIX file (offline or pinned version)

Download `claude-agent-lens-0.2.0.vsix` and `claude-agent-lens-0.2.0.vsix.sha256` from the
[v0.2.0 release](https://github.com/Spawnfile/claude-agent-lens/releases/tag/v0.2.0), or use the GitHub CLI:

```sh
gh release download v0.2.0 --repo Spawnfile/claude-agent-lens
```

**Linux**

```sh
sha256sum -c claude-agent-lens-0.2.0.vsix.sha256
code --install-extension claude-agent-lens-0.2.0.vsix
```

**Windows (PowerShell)**

```powershell
(Get-FileHash .\claude-agent-lens-0.2.0.vsix -Algorithm SHA256).Hash.ToLower()
Get-Content .\claude-agent-lens-0.2.0.vsix.sha256   # the two hashes must match
code --install-extension .\claude-agent-lens-0.2.0.vsix
```

You can also install from the UI: **Extensions** view → `…` → **Install from VSIX…**.
On a managed (company) machine, installing extensions or VSIX files may be restricted by policy. Check with your admin first.

## 3. Use it

1. Open your Git repository in VS Code.
2. Click the **Claude Agent Lens** icon in the Activity Bar.
3. Try **Open Mock Scenario** to see the UI without Claude Code.
4. Run `claude` in the integrated terminal and give it a task. The session appears on its own; sessions running elsewhere can be added with **Track Session…**.

Claude Code logs are read from `~/.claude/projects` (Linux) or `%USERPROFILE%\.claude\projects` (Windows).
Set `claudeAgentLens.claudeConfigDir` if you use a custom `CLAUDE_CONFIG_DIR`.
Run Claude Code natively on Windows (PowerShell or cmd). Sessions started inside WSL are not visible to Windows VS Code.

## Uninstall

From the **Extensions** view (gear icon → **Uninstall**), or:

```sh
code --uninstall-extension AlperEkmekci.claude-agent-lens
```

Uninstalling removes the extension only; Claude Code and Git settings are untouched.

## Build from source

**Linux**

```sh
git clone https://github.com/Spawnfile/claude-agent-lens.git
cd claude-agent-lens
npm ci
npm test
npm run package          # creates claude-agent-lens-0.2.0.vsix
sha256sum claude-agent-lens-0.2.0.vsix > claude-agent-lens-0.2.0.vsix.sha256
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/Spawnfile/claude-agent-lens.git
cd claude-agent-lens
npm ci
npm test
npm run package          # creates claude-agent-lens-0.2.0.vsix
```

Then install the VSIX as in section 2.
