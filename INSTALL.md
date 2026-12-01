# Local install

Agent Monitor ships as a single `.vsix` file that works on both Linux and Windows desktop VS Code (1.90 or newer).
You need `git` on your `PATH` and Claude Code CLI installed. Node.js is only needed to build from source.

## 1. Get the VSIX

Download `agent-monitor-0.1.0.vsix` and `agent-monitor-0.1.0.vsix.sha256` from the
[v0.1.0 release](../../releases/tag/v0.1.0), or use the GitHub CLI:

```sh
gh release download v0.1.0 --repo Spawnfile/agent-monitor
```

## 2. Verify and install

**Linux**

```sh
sha256sum -c agent-monitor-0.1.0.vsix.sha256
code --install-extension agent-monitor-0.1.0.vsix
```

**Windows (PowerShell)**

```powershell
(Get-FileHash .\agent-monitor-0.1.0.vsix -Algorithm SHA256).Hash.ToLower()
Get-Content .\agent-monitor-0.1.0.vsix.sha256   # the two hashes must match
code --install-extension .\agent-monitor-0.1.0.vsix
```

You can also install from the UI: **Extensions** view → `…` → **Install from VSIX…**.
On a managed (company) machine, installing from VSIX may be blocked by policy. Check with your admin first.

## 3. Use it

1. Open your Git repository in VS Code.
2. Click the **Agent Monitor** icon in the Activity Bar.
3. Try **Open Mock Scenario** to see the UI without Claude Code.
4. Run `claude` in the integrated terminal, give it a task, then click **Select Live Session**.

Claude Code logs are read from `~/.claude/projects` (Linux) or `%USERPROFILE%\.claude\projects` (Windows).
Set `agentMonitor.claudeConfigDir` if you use a custom `CLAUDE_CONFIG_DIR`.
Run Claude Code natively on Windows (PowerShell or cmd). Sessions started inside WSL are not visible to Windows VS Code.

## Uninstall

```sh
code --uninstall-extension local.agent-monitor
```

## Build from source

**Linux**

```sh
git clone https://github.com/Spawnfile/agent-monitor.git
cd agent-monitor
npm ci
npm test
npm run package          # creates agent-monitor-0.1.0.vsix
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/Spawnfile/agent-monitor.git
cd agent-monitor
npm ci
npm test
npm run package
```
