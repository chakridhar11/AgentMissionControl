# Agent Mission Control 🚀

**An Autonomous 7-Phase AI Software Engineering Dashboard for Windows 11**, powered by **OpenCode** and **Tauri**.

Agent Mission Control takes a project prompt (or an existing codebase) and autonomously executes every phase of the software development lifecycle—**repeating and self-correcting until all requirements are satisfied, build/test errors are fixed, and quality checks pass.**

---

## ✨ Key Features

- **7-Phase Self-Correcting Pipeline:**
  1. **Research** (`docs/01-research.md`) – Analyzes requirements, architecture, and dependencies.
  2. **Planning** (`docs/02-plan.md`) – Generates an actionable markdown task checklist.
  3. **Design** (`docs/03-design.md`) – Defines UI/UX flows, data schemas, and component specs.
  4. **Implementation** – Iteratively writes code until every checklist item is completed (`[x]`).
  5. **Testing & Error Auto-Fix Loop** – Runs real local builds/tests (`npm run build`, `gradlew.bat assembleDebug`, `pytest`) and feeds compiler errors back to OpenCode until exit code `0`.
  6. **Quality & Improvement Check** (`docs/04-quality.md`) – Audits edge cases, security, and polish before release.
  7. **Deployment** – Initializes Git, commits changes, and pushes automatically to your GitHub repository.
- **Per-Phase Live Terminals:** Dedicated streaming console for every phase to inspect tool calls, compiler logs, and retry attempts.
- **Smart Resume & Incremental Updates:** Automatically skips completed phases on resume, or use **Add Feature / Request Update** to add new features to existing apps.
- **Open Project & Clone Repo:** Browse any existing local folder or clone any GitHub repository to start improving it immediately.
- **1-Click Environment Setup & Auto-Updater:** Checks prerequisites on startup (`OpenCode`, `Git`, `GitHub CLI`), auto-fills your `@username/repo`, and notifies you when new patch releases are available.

---

## 💻 Installation (Windows 11)

1. Go to the [**Releases**](../../releases) page and download **`AgentMissionControl_0.1.0_x64-setup.exe`**.
2. Run the installer *(if Windows SmartScreen appears on first launch, click **More info** -> **Run anyway**)*.
3. Open **Agent Mission Control** from your Start Menu.

---

## ⚙️ First-Time Setup

When you launch the app for the first time, the top **Environment Setup** bar checks your PC automatically and provides **1-click install/login buttons** for:

1. **OpenCode CLI** (`opencode`) – Runs free cloud LLMs (`opencode/deepseek-v4.1-flash-free`, `opencode/nemotron-3.5-lightning-free`, `opencode/big-pickle`) or your own API key (`Google Gemini`, `Groq`, `OpenAI`, `Anthropic`).
2. **Git & GitHub CLI** (`git` & `gh`) – Required for automated repository creation and pushing updates.
3. **GitHub Login** – Click **Login to GitHub** in Settings: a popup shows your **XXXX-XXXX** code (copied to clipboard) and opens GitHub's Device Activation box in your browser so you can paste the code and authorize.

### Target Stack Requirements (For Phase 5 Local Verification)
- **Web / React / Node:** Node.js (LTS) installed.
- **Android Studio / Gradle:** JDK 17+ and Android SDK configured.
- **Python:** Python 3.10+ and `pytest` installed.

---

## 🛠️ Building from Source

```powershell
git clone https://github.com/chakridhar11/AgentMissionControl.git
cd AgentMissionControl
npm install
npm run tauri build -- --bundles nsis
```

---

## Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).
