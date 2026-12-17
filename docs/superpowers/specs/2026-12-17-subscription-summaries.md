# Meeting summaries using an existing subscription

Approved, December 17, 2026.

## Outcome

A user can choose Codex or Claude Code for one meeting without setting up a local language model or entering an API key. Keep the current provider and automatic processing settings unchanged. Transcription and speaker identification stay on the Mac.

## Meeting workflow

- Add **Summarize with…** to the meeting’s Processing menu. Offer the existing configured provider alongside Codex and Claude Code. Show setup help for missing, outdated, signed-out or API-key-only clients. Settings → Advanced shows availability without making a model request.
- For a recording without a transcript, run the normal local speech stages first. For an existing usable transcript, reuse it. Honor speaker review. If a different run is already active, offer the existing stop control before starting another.
- Before a cloud request, name the provider and meeting and explain what leaves the Mac. Send the speaker-labeled transcript, relevant title, selected template and detail instructions. Exclude audio, personal notes, unrelated glossary entries, attachments and other meetings. Use the corrected transcript. Make the user confirm for this meeting, including when retrying. Discard any unconsumed choice on cancellation or restart. If confirmation is lost, require a fresh choice before sending.
- Request Markdown notes and structured action items together so the user does not need a second provider. Preserve templates, action-item provenance, existing task edits and notes history. Show the provider that produced the saved summary. The new notes work in the existing reader and exports.
- Stop processing must terminate the owned request, prevent later work and release the meeting for deletion. A timeout, invalid response, stale transcript, login error or usage limit preserves the last saved notes and tasks. Explain how to retry or choose a different provider. Do not retry automatically, shorten input silently or switch providers.

## Provider and privacy boundaries

Use each user's unmodified, locally installed CLI and its own sign-in. MeetingNotes does not collect, exchange, read or store login tokens. Check the active authentication mode through each CLI, reject API billing or unknown modes, and avoid inheriting provider keys or alternate endpoints. Usage follows account limits and account-level billing settings. Do not promise zero cost. Make no real provider calls during development or CI without separate authorization.

Use a fresh temporary working directory and standard input. Treat meeting text as untrusted data. Disable tools, hooks, external integrations and session persistence where supported. Verify effective isolation for each supported CLI version before enabling it. A read-only sandbox alone still permits reads. If controls cannot be enforced, show the limitation and keep that integration unavailable. Never include transcript text, provider output or credentials in arguments, diagnostics or logs.

[Codex authentication](https://learn.chatgpt.com/docs/auth) and [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) describe saved CLI sign-in and scripting. [Claude Code programmatic use](https://code.claude.com/docs/en/headless) and [plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) describe print mode. Follow [Anthropic’s product and authentication conditions](https://code.claude.com/docs/en/legal-and-compliance) for use of the original CLI, user-controlled sign-in and distribution. No hosted proxy, embedded Claude login or repackaged binary.

## Alternatives and scope

A global provider switch could send automatically processed recordings to the cloud and could affect Ask and Weekly, which share the existing language-model client. Choose explicit per-meeting use first. Leave Ask, Weekly, background processing, bulk processing and standalone task re-extraction on their existing paths. Direct API keys and bundled CLI installation are outside this change.
