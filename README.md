<div align="center">

<img src="docs/banner.png" alt="MeetingNotes" width="100%" />

<h1>MeetingNotes</h1>

<p><strong>Record a meeting on your Mac and get a transcript with named speakers, structured notes and action items, using models that run on your own machine.</strong></p>

[![Platform](https://img.shields.io/badge/macOS-26%2B-000000?logo=apple&logoColor=white)](https://support.apple.com/en-us/HT201260)
[![Apple Silicon](https://img.shields.io/badge/Apple%20Silicon-arm64-333333?logo=apple&logoColor=white)](https://support.apple.com/en-us/HT211814)
[![Version](https://img.shields.io/badge/version-1.44.0-brightgreen)](docs/releases/v1.44.0.md)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Website](https://img.shields.io/badge/website-dbbaskette.github.io%2FMeetingNotes-FFB224)](https://dbbaskette.github.io/MeetingNotes/)

</div>

![A finished meeting: notes in the centre, speakers and export on the right, audio player below](docs/screenshots/summary.png)

## Less waiting, clearer voices, useful follow-through

**1.19** adds a live **Actions** view across all meeting dates, pinned groups, and
**Prepare next meeting** in each group's menu. Preparation shows saved decisions,
open questions and unfinished tasks with links to their source meetings—no extra
model or account required. Ungrouped stays first, followed by pinned groups.

Speaker review explains why a voice needs confirmation. Settings → Organization →
Speakers has a searchable, compact roster: expand **Voiceprints** to see confirmation sources
and undo the last voiceprint change. Merging people preserves native profiles.

In **Settings → Processing**, optionally enable **Generate notes before naming every
voice**. Later naming resolves exact `SPEAKER_00`-style references in notes and tasks,
with a Notes history snapshot; it never guesses substitutions for existing names.
Saved weekly reports remain immutable. Transcription and voice analysis show separate
progress, long meetings use memory-saving scheduling, and **Stop processing…** asks before stopping
only the current meeting while retaining its audio. See the [1.19 release notes](docs/releases/v1.19.0.md).

**1.20** lets you delete unwanted captures from **Needs attention → Capture recovery**
without hunting for them in Finder. **Delete…** lists the recording's files by what
they hold, then moves them to the macOS Trash. It also fixes Obsidian sync falsely
reporting an existing vault as unavailable after a reboot or remount changes disk
device numbers. See the [1.20 release notes](docs/releases/v1.20.0.md).

**1.21** adds motion to the interface: a recording pill in the title bar when you
are away from the Library, a **Needs attention** inbox you can collapse to one line,
a selection highlight that glides between tabs, and toasts that slide in and wait
while you read them. Error toasts now stay until you dismiss them. Animations
follow the macOS **Reduce Motion** setting. See the [1.21 release notes](docs/releases/v1.21.0.md).
1.21.1 fixes a lost click on a meeting's group button while its title is being
edited; see the [1.21.1 release notes](docs/releases/v1.21.1.md).

**1.22** lets you ask a question across all your meetings: open ⌘K, type it and
press **Shift+Enter** for an answer from the local model with links to the
meetings it came from. Automatic voice matching now names most returning voices,
a likely name can be confirmed with one click, and voices that barely spoke no
longer pause a meeting. Drag-and-drop import works again, and ⌘R records from any
screen. See the [1.22 release notes](docs/releases/v1.22.0.md).

1.22.1 keeps app audio when a Bluetooth headset switches between its music and
call modes at the start of a recording; see the
[1.22.1 release notes](docs/releases/v1.22.1.md).

**1.23** adds an optional **WhisperKit** transcription engine for harder audio,
titles a recording from your calendar when you opt in, and lets you **ask a
question inside one meeting** with answers that jump to the quoted moment. A
silent recording now asks before it stops, tasks keep their owners, and
Library-wide Ask follows your search filters. See the
[1.23 release notes](docs/releases/v1.23.0.md).

**[1.44](docs/releases/v1.44.0.md)** keeps recording when another invite starts.
Choose **Switch meetings** to save and restart. Automatic switching is opt-in
and conflicts always wait for your choice. Today prepares recurring meetings,
Actions finds repeated commitments, and follow-ups link back to the audio.
PDF, Markdown and Google Docs share four document presets.

**Split recording…**
repairs recordings that already hold two meetings, suggesting where the second
one starts. See the [1.24 release notes](docs/releases/v1.24.0.md).

**1.25** can read your **Google Calendar** directly, through the Google account
you connect in MeetingNotes, as an alternative to the Mac's Calendar. Invite
attendees are cleaner for speaker suggestions: rooms and people who declined
are left out. See the [1.25 release notes](docs/releases/v1.25.0.md).

1.25.1 adds **Check calendar now**, which shows the event a recording would be
titled after and the next meeting, and makes the Google setup guide reachable
from the app; see the [1.25.1 release notes](docs/releases/v1.25.1.md).

1.25.2 lets a slow local model finish its notes: answers are streamed, so a
summary fails only when the model really stalls, and "thinking Off" uses the
lowest level a model offers when it can't turn thinking off; see the
[1.25.2 release notes](docs/releases/v1.25.2.md).

1.41 turns meeting PDFs into paginated reports with numbered sections, bookmarks
and tables that repeat their column headings across pages. See the
[1.41 release notes](docs/releases/v1.41.0.md) and [1.43 release notes](docs/releases/v1.43.0.md).

## Optional automatic voice matching

1.18 restores automatic naming for strong native voiceprint matches as an explicit opt-in. Enable **Settings → Processing → Automatically match known voices**. Short, ambiguous and duplicate identity matches stay in review; automatic names are clearly labeled and remain editable. Only your explicit confirmations train voiceprints. Existing assignments are not rewritten. See the [1.18 release notes](docs/releases/v1.18.0.md) for safeguards, upgrade details and verification.

### A clearer, calmer interface

1.17 applies the Golden Gate-inspired design across Library, meeting details, Weekly, Settings and setup: cool layered surfaces, restrained diffused navigation/menus, flatter expandable groups and readable opaque notes. Light and dark themes share clear selection and keyboard focus, with reduced-effects fallbacks. This is a CSS interpretation, not native OS Liquid Glass. Existing workflows and library data are unchanged; no speech assets need to be prepared again if they are already ready.

The reusable, stack-neutral [Golden Gate design skill](macos-goldengate-skill/SKILL.md) is included for web, Electron and native projects. See the [1.17 release notes](docs/releases/v1.17.0.md) and [updated Settings](docs/screenshots/settings.png).

## What you get

- **Capture without a virtual audio device.** One click records any app's audio (Zoom, Teams, FaceTime, a browser tab) mixed with your microphone, using a Core Audio process tap.
  Microphone timing accounts for delayed buffers; see the [1.14.9 capture fix and playback check](docs/releases/v1.14.9.md).
- **Local transcription with simpler setup.** On Apple Silicon/macOS 26+, Apple SpeechTranscriber transcribes and SpeakerKit OSS separates the voices. No Whisper server, Python environment, Hugging Face account, token or gated-model approval. For noisy rooms, accents, jargon or languages Apple does not offer, you can switch to an optional **WhisperKit** engine (Whisper large-v3-turbo as Core ML, a one-time 627 MB download) in Settings → Processing; see [Models](docs/guide/models.md#optional-whisperkit-for-higher-accuracy).
- **A transcript with real names.** Name voices using your existing roster. Confirmed native voice samples power similarity-ranked suggestions in later meetings. Confirm suggestions yourself, or opt into conservative automatic matching in Settings → Processing.
- **Notes you can act on.** By default a local LLM writes an overview, discussion points, decisions and open questions, then extracts action items with owners and due dates. Each item links back to the line it came from.
- **Notes shaped for your meeting.** Choose General, 1:1, Standup, Customer call, Interview or Decision review templates per group or meeting. Existing notes change only when you explicitly re-run processing.
- **A Library that stays organised.** Groups, search across titles, notes and transcripts, and a **Needs attention** panel for failed runs, required speaker review and interrupted recordings. Renames made in meeting details appear when you return, without switching filters or reloading your groups.
- **Uninterrupted processing and recording controls.** Browse one Library scroll area, open an in-progress meeting while other meetings are selected, and queue recordings without a blocking popup. Menu-bar controls and an optional global start/stop shortcut let you manage capture without switching windows.
- **Ask your meetings.** Ask a question across the library (⌘K, **Shift+Enter**), across just the meetings your search filters allow, or inside one meeting from its page. Answers cite numbered passages; a transcript citation jumps the player to that moment. Each answer says whether the model ran on this Mac or names the endpoint the question was sent to. See [Asking your meetings](docs/guide/meetings.md#asking-your-meetings).
- **Saved weekly reports.** Themes across the week's meetings, recaps, decisions, and actions, preserved as static snapshots until you explicitly regenerate them.
- **Exports when you want them.** Apple Reminders, Google Tasks, Google Docs, PDF, Markdown, an Obsidian vault, or a webhook.

| Library | Naming voices |
| :---: | :---: |
| ![Library with expanded meeting groups and clear selection surfaces](docs/screenshots/library.png) | ![A meeting paused for speaker review](docs/screenshots/speaker-id.png) |
| **Recording** | **Weekly** |
| ![A recording in progress with level meter and Stop](docs/screenshots/recording.png) | ![The Weekly view](docs/screenshots/weekly.png) |

## Install and first recording

**Required:** Apple Silicon with **macOS 26 or newer**, about 16 GB of RAM recommended, and FFmpeg (`brew install ffmpeg`) for media inspection, sample playback and recovery. Use [LM Studio](https://lmstudio.ai) or [Ollama](https://ollama.com) with a chat model for automatic notes, Ask and Weekly. For individual meetings you can also [use a Codex or Claude Code subscription](docs/guide/models.md#subscription-summaries). Native speech assets need internet for initial setup; inference runs locally after that. Supported languages depend on Apple's assets on your Mac; the initial evaluation used English (en-US).

GitHub releases publish source and release notes without binary installer assets. Build from source, or create a local DMG/ZIP with the [packaging instructions](docs/guide/development.md).

```bash
git clone https://github.com/dbbaskette/MeetingNotes.git
cd MeetingNotes
brew install ffmpeg
./scripts/setup.sh           # source setup; requires Xcode 26+ / macOS 26+ SDK
npm start                    # launch the built source app, or npm run dev
```

Installed apps need no Xcode, Node, Python or Whisper server. Source builds need Node 22.22.2 or newer in the 22.x line and Xcode 26+ with the macOS 26 SDK. See [Development and packaging](docs/guide/development.md).

On first launch, the three-step setup wizard covers capture permissions, **Prepare native speech**, and the LLM runtime. Speech setup downloads Apple-managed language assets and about **11 MB** of pinned, integrity-verified public SpeakerKit models, without a token. Downloads can be cancelled and retried in **Settings → Processing**. macOS asks for **Microphone** and **Screen & System Audio Recording** the first time you record. Missing speech assets do not prevent recording; prepare them before processing.

1. Click **Record**, choose an app or **All system audio**, check the microphone and group, then click **Start recording**.
2. Choose **Stop** in the title bar. Choose **Stop and process** to start transcription immediately.
3. To skip processing, choose **Save without processing** or **Stop and discard**. Discarded recordings can be restored from Recently deleted.
4. If a voice is not recognised, name it and click **Continue**.
5. Read the notes. Edit them, check off action items, or export.

More detail: [Recording](docs/guide/recording.md) · [Working with meetings](docs/guide/meetings.md)

### Upgrading from 1.15 or earlier

Native speech (Apple transcription + SpeakerKit) replaced the Whisper server and pyannote in 1.16.0 and has been the default ever since. If you are coming from 1.15 or earlier:

1. Finish recording/processing, quit the app and make a [Library backup](docs/library-backup.md). Install the new **MeetingNotes** app when ready; building it does not replace or restart your running app.
2. Open **Settings → Processing** and click **Prepare native speech**. Wait for both language assets and speaker models to be ready. Every installation uses Apple + SpeakerKit, regardless of old saved settings.
3. Record/process a new meeting, or explicitly reprocess one old meeting to compare. Existing audio, groups, notes, exports, saved weekly reports and dictionary rules remain in the same library. Upgrading does not regenerate your meetings. Reprocessing preserves the previous transcript in the meeting folder and saves existing notes/tasks to history where applicable; it is not a side-by-side comparison UI.
4. Review the new voices and assign your existing saved people. New diarization labels are run-local: `SPEAKER_00` in a new run is **not** assumed to be the same person as `SPEAKER_00` in an old run. New confirmations teach native profiles; old legacy profiles are retained separately and never mixed with the new model's vectors.
5. Keep your LLM configured for summaries/action items and keep FFmpeg for media tools. Recording, speaker review, shared transcript/summary terminology corrections, notes history, PDF/Markdown exports, groups, Obsidian sync and the rest of the full app remain available.

**What this buys us:** fewer setup steps and accounts, no local Whisper/Python servers or bundled Python/PyTorch payload, on-device Apple transcription with genuine word timing, compact native speaker centroids, and the same full meeting workflow. The helper runs only for its operation, then exits. The Whisper server and model manager, Hugging Face token setup, remote STT endpoints and the old engine selector are removed, not hidden, and there is no fallback to them. (The optional WhisperKit engine added later is a different thing: a Core ML model run by the same native helper.) Initial Apple language assets and public SpeakerKit downloads still require internet; LLM setup remains separate.

**Voice matching is preserved, not silently converted.** Different models produce incompatible embedding spaces, even at the same vector length. Native profiles are tagged by SDK/model revision and representation. Suggestions show **similarity**, not a confidence percentage. Automatic matching is off by default; enable **Settings → Processing → Automatically match known voices** for conservative heuristic assignments (similarity ≥ 0.80, a lead of ≥ 0.05 over the next candidate, at least 10 seconds of non-overlapping speech across two turns). An unnamed voice whose best candidate scores ≥ 0.60 with the same lead is offered for one-click confirmation instead. Short/ambiguous voices, duplicate identity claims and incompatible profiles stay in review. **Auto-matched** names remain editable, do not train profiles, and are never labeled human-confirmed; **Confirm this voice** explicitly teaches the profile. Enabling/disabling the setting does not rewrite existing meetings. Broader cross-meeting calibration remains follow-up work. Missing/zero vectors leave a voice available for manual naming instead of failing processing.

**Beta users:** **MeetingNotes Beta** is a separate comparison app with its own bundle ID and its own copied audio, original transcripts and native profiles under `~/Library/Application Support/MeetingNotes Beta/`. It is not part of the regular app, it is not the regular app's live library, and its changes are not imported. It is built from source with `npm run dist:beta`. Use the regular app to process and name voices; keep the beta only for side-by-side comparisons. See the [comparison guide](docs/guide/speech-beta.md).

**Limits:** the beta evaluation supported promoting native speech to the regular app, but synthetic timing tests are not proof of accuracy on every accent, microphone, overlap or noisy meeting. Broad accuracy, peak-memory and held-out identity calibration remain follow-up evaluation work. No universal speed/accuracy advantage over Whisper is claimed. For a regression or unsupported language, quit and reinstall [1.15.0](docs/releases/v1.15.0.md). Keep a backup before reprocessing; rollback cannot undo overwritten outputs. Old Whisper caches, Hugging Face credentials and legacy voice profiles are left untouched for rollback, but 1.16 and later neither read nor use them. Native inference requires supported Apple assets; it does not fall back silently or download during processing.

## How it works

MeetingNotes is an Electron app with Swift capture and native speech helpers. Speech runs in a helper per operation and exits afterwards; only the configured summary LLM has a managed server lifecycle.

```mermaid
flowchart TD
    rec([Record]) --> tap["Swift helper<br/>CoreAudio process tap"]
    tap -->|mixed M4A| pending["Meeting · pending"]
    pending -->|Process| prep["Pinned native locale<br/>same mixed audio timeline"]
    prep --> stt["Transcribe<br/>Apple SpeechTranscriber"]
    prep --> dia["Separate voices<br/>SpeakerKit"]
    stt --> merge[Merge]
    dia --> merge
    merge --> id["Identify voices<br/>against your roster"]
    id --> review{"Any voice<br/>needs review?"}
    review -->|Yes| gate{{"Paused: name voices"}}
    review -->|No| sum["Summarize<br/>LM Studio or Ollama"]
    gate -->|Continue or Skip| sum
    sum --> ext["Extract action items"]
    ext --> done([Done])
```

Transcription and diarization run in parallel; for a meeting of an hour or longer, or when free memory is under 2 GB, they run one after the other to save memory. Each meeting is one row in SQLite (`~/Documents/MeetingNotes/db.sqlite`) and one folder of plain files (`transcript.md`, `summary.md`, `action-items.json`) under `meetings/`. If the app quits mid-run, processing resumes on the next launch; a failed meeting waits for **Retry**, which restarts from the last completed stage.

The native language choice is pinned per processing run and retained for crash recovery. Explicit upstream reprocessing starts a new selection. Native raw output retains real word timestamps; the displayed transcript groups those words into speaker turns so searching, phrase corrections and notes generation remain usable. Speaker samples use that same mixed recording timeline.

Native profiles live at `<library>/voice-profiles/`; legacy profiles stay at `<library>/speakers/embeddings/`. Re-downloadable SpeakerKit files live under `~/Library/Application Support/MeetingNotes/speech-models/`; Apple manages its own language assets. See [storage](docs/guide/settings.md).

## Integrations

| Target | What it does |
| --- | --- |
| **Apple Reminders** | Adds your action items to a Reminders list. |
| **Google Tasks / Docs** | Sends action items to Tasks, or the notes to a Doc. Uses your own OAuth client: [setup](docs/google-setup.md). |
| **Markdown / PDF** | Saves the notes as a file, with the action items you select. Generated locally. |
| **[Obsidian](docs/obsidian-sync.md)** | Keeps one Markdown note per finished meeting in a vault folder. One-way. |
| **[Webhook](docs/exporters.md)** | POSTs a `meeting.completed` payload to an HTTPS or localhost endpoint (n8n, Zapier, Slack, Telegram templates). |
| **[URL scheme](docs/url-scheme.md)** | `meetingnotes://record`, `…/stop`, `…/open` for Shortcuts, Stream Deck or scripts. |

## Privacy and security

**What stays on your Mac by default:** audio, transcripts, notes, the speaker roster and the database. With the default settings, transcription, diarization and summarization all run locally, and the app sends no telemetry and needs no account.

**Your calendar, only if you turn it on:** calendar-aware recording is off by default. When you turn it on in Settings › Recording, macOS asks for calendar access; MeetingNotes then reads, on this Mac only, the event happening when a recording starts. It keeps that event's title, start and end, recurring-series identifier and the attendees' display names with the meeting, uses the title for the recording (a title you type always wins) and offers the names when you name voices. It never stores attendee e-mail addresses, never writes to a calendar and keeps calendar access local. Calendar-derived meeting titles and speaker names can be included in the summaries and exports you choose. While the setting is off, or access is denied, no calendar API is called. See [Recording](docs/guide/recording.md#calendar-aware-recording).

**What can leave, and only if you set it up:**

| You configure | What is sent | Where |
| --- | --- | --- |
| A confirmed subscription summary | Speaker-labeled transcript, meeting title, template and detail instructions for that meeting | OpenAI via Codex or Anthropic via Claude Code |
| A remote LLM endpoint | Transcript text for notes/action items; for **Ask**, your question and the quoted passages (the answer names the host) | That endpoint |
| Google Tasks or Docs export | The items or notes you export | Google |
| A webhook | The meeting payload, per the template and owner filter | Your URL |
| Obsidian sync | Notes written into your vault | Wherever the vault itself syncs |
| Native speech preparation | Public model/language asset download requests; no meeting content, account or token | Apple's asset service and Hugging Face's public model hosting/CDN |

**How the app is hardened:**

- The window runs sandboxed with context isolation and no Node integration. It can only call a fixed API exposed by the preload.
- Every IPC call's arguments are checked against a schema before its handler runs ([`channel-schemas.ts`](electron/main/ipc/channel-schemas.ts)); a test fails if a channel has no schema.
- A Content-Security-Policy denies everything by default and allows only bundled scripts. Links in notes open in your browser and can never navigate the app window.
- The Google refresh token, Google client secret and webhook bearer token are encrypted with the macOS keychain and are never sent to the window. Hugging Face credentials left by versions before 1.16 are not read or modified.
- The `meetingnotes://` URL scheme is treated as untrusted input, and capture is limited to a signed helper that stops if the app exits.

## Documentation

- **Using it:** [Recording](docs/guide/recording.md) · [Working with meetings](docs/guide/meetings.md) · [Models](docs/guide/models.md) · [Settings and storage](docs/guide/settings.md)
- **Integrations:** [Exporters and webhooks](docs/exporters.md) · [Google setup](docs/google-setup.md) · [Obsidian sync](docs/obsidian-sync.md) · [URL scheme](docs/url-scheme.md)
- **Keeping it safe:** [Library backup and restore](docs/library-backup.md) · [Capture and processing reliability](docs/reliable-capture-processing.md)
- **Building it:** [Development and packaging](docs/guide/development.md) · [Local CI](docs/local-ci.md) · [Manual smoke test](docs/manual-smoke-test.md)
- **What changed:** [Release notes](docs/releases/)

Everything is indexed in [docs/README.md](docs/README.md).

## Development

```bash
npm run dev            # Vite + Electron with hot reload
npm run build:speech   # bundled Apple/SpeakerKit Swift helper (Xcode 26+ SDK)
npm test               # full suite, under Electron's Node (no native rebuild)
npm run lint           # whole repository, zero warnings
npm run smoke:source   # build, then launch against a synthetic library
npm run dist           # capture + native speech + app -> local DMG/ZIP
```

CI runs in disposable macOS VMs through Kiln. Preview the checks with `kiln --json ci plan --mode full`. See [Local CI](docs/local-ci.md).

## License

MIT. See [LICENSE](LICENSE).

## Acknowledgements

- [Argmax SpeakerKit OSS](https://github.com/argmaxinc/argmax-oss-swift) for native speaker diarization and voice embeddings; [SDK/model notices](docs/speech-beta-notices.md)
- Apple SpeechTranscriber for on-device macOS transcription
- [LM Studio](https://lmstudio.ai) and [Ollama](https://ollama.com) for local LLM runtimes
- [AudioCap by @insidegui](https://github.com/insidegui/AudioCap), the process-tap reference that made capture possible
