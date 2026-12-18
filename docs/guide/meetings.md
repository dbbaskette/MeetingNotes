# Working with meetings

Use the sidebar to switch between **Library**, **Today**, **Actions**, **People**, **Collections**, **Weekly** and **Settings**. A meeting page has four tabs, **Summary**, **Transcript**, **Actions** and **Private notes**.

Open a meeting from the Library and choose **Private notes** to jot down a reminder while processing runs. Click **Save notes** to keep it with that meeting. You can return to edit it after processing finishes. Regenerating the summary preserves your personal notes.

## Choose a summary provider

Open **Processing → Summarize with…** (or **Options** for a new recording). Select the configured provider, Codex or Claude Code. Review what will be sent and confirm the meeting. The app reuses a saved transcript when available. For a new recording it transcribes locally and pauses for speaker review when needed. See [subscription setup and privacy](models.md#subscription-summaries).

The **Processing** menu shows which provider generated the saved notes. If the request fails or you stop processing, the previous notes and tasks are kept. Use **Summarize with…** again to retry with a subscription. A regular resume uses your configured provider.

## Today and meeting preparation

Choose **Today** to check your current and next calendar events if calendar-aware recording is enabled, open a group preparation brief, review overdue assignments and see work assigned to others. **Customize** remembers which sections you show. Choose yourself in Settings for ownership filters.

When the event title matches one group name or a recent meeting in one group, Today previews the last discussion, a task and a question when available. Matching ignores case and extra spaces. Ambiguous names stay unlinked. Use **Prepare a group meeting** to choose a different group.

The review inbox links to meetings waiting for speaker names, tasks without an owner and saved meetings awaiting review. Open a meeting to check assignments, terms and decisions. Mark it reviewed when finished.

Open **Prepare next meeting** for a group to compare decisions, see repeated open questions and check unfinished tasks. The decision log and questions start with 25 completed meetings. Load earlier meetings to extend the history. Matching question wording is grouped after punctuation and case normalization. Open the source to jump to an exact recorded quotation when available. A paraphrase opens the saved notes.

## People and smart collections

Choose **People** and select a speaker to see completed meetings, decisions and unresolved questions from those meetings. The commitments list uses the linked speaker identity. A name typed without a speaker link may appear in Actions only. **Search or ask** limits results to meetings with that speaker. Answers can include what other people said in those meetings.

Choose **Collections** to find recordings by source or status, or select **New collection**. Enter a project or topic, optionally choose filters such as dates and speaker, name it and choose **Save collection**. Opening a collection runs the search again. **Edit** opens the saved query and filters. Choose **Update collection** to keep changes. Deleting a collection keeps its meetings. Saved filters from earlier versions appear here automatically.

**Actions** offers one-click filters for overdue items, the next seven days and work without dates. If nothing matches, use the link to reset the filters. In **Settings**, type a feature name to search across categories or choose a section to clear the search.

## Reading a meeting

In narrow windows, the same sidebar stays visible while the meeting list and reader take turns. Use **Back** to return to the list. Widening the window keeps your reader and draft open. Choose **Filter** to change the sort order or refine the list. **⌘K** opens search with the current query, group and filters. **Search everywhere** removes those restrictions.

In the three-pane Library, completed meetings can show an open task or speaker names below the title. Select a row to read its notes. Standard notes surface decisions and next steps before discussion. Editing, copying and exporting use the original Markdown order. Times beside decisions or tasks link to exact passages when the transcript is available. Select a time to play it.

The compact player includes a seek bar, elapsed time, playback speed, mute and bookmarks. Drag the waveform to move through the recording. When a waveform cannot be generated, the seek bar still works for playable audio.

## Bookmarks, playback and review

Use **Bookmark** or **⌘⇧B** during recording or playback. Choose Important, Decision, Follow-up, Question or Personal note. **Timeline** below a meeting shows a local audio waveform, speaker colors, timestamps and private annotations. Select a bookmark or chapter to jump to that passage. Chapters are estimated from timed speech, topic vocabulary, pauses and transitions. The timeline still offers transcript navigation when audio cannot be decoded.

Choose **Review** to check uncertain speakers, dictionary matches, and assignments. **Edit** lets you change a task, owner and due date directly in Review. Choose **Save** to keep the assignment, then **Draft follow-up** to start writing. Review opens beside the notes or underneath them on small windows. The decision log starts with decisions found under saved decision headings. Confirm, revise or supersede them and expand History to see earlier versions. Check questions off to resolve them. **Mark reviewed** clears the review queue entry without changing any individual decision status. Close to skip. Reprocessing, task changes and decision revisions reopen review.

## Preparing for recurring meetings

With calendar awareness on, **Today** prepares each matching upcoming series from its five most recent completed meetings. The preview shows overdue work, revised decisions and unresolved questions. Select a source to open that meeting. A matching quote jumps to the recording. Group preparation remains available from the Library.

## Follow-ups and personal notes

**Follow-up** drafts an executive recap, attendee email, Slack or Teams update, decisions and commitments, or next meeting agenda. It uses saved meeting content locally. **Check sources** lists missing owners and dates and links exact transcript matches to audio. Private notes and bookmarks stay out of generated drafts. Edit, choose **Preview**, then **Approve and copy**. Nothing is sent. Each edited format saves separately on this Mac. Check the save status before leaving. A saved draft survives switching meetings and is included in local library backups. If the meeting changes, use **Reset draft** to replace your edits with a fresh version.

In **Private notes**, insert a timestamp while listening and use it to jump back. Select a passage or position the cursor on a line, choose **Make task from selection** and review the text before creating a shared action. Use **Today → Search my notes** or **⌘K → My notes** for local, opt-in search of saved personal notes. Personal notes and bookmarks are excluded from AI and shared exports. They are stored in the local library database and included in library backups.

## The speaker-ID gate

*Name unknown voices once.*

After diarize + identify, meetings continue automatically when no voices need review, including recordings with no detected voices. The pipeline uses the same **Needs review** rules as the Speakers panel: an unknown voice, a match below 80% confidence, or fewer than two diarization segments pauses at `awaiting_speaker_id`. The library row turns amber with a `NAME VOICES` chip and (if the app isn't focused) a native notification. In the detail view each voice shows **Unknown**, **Probably <name>** (legacy), **Auto-matched · similarity …**, or **Confirmed**, plus confidence, speaking duration, impacted transcript lines, and a short playable sample. Ranked suggestions can be confirmed in one click; select multiple voices to assign them to one roster entry in a single operation, with an impact preview before transcript lines change. **Continue** re-merges the transcript with real names and proceeds; automatic continuation also re-merges names before summarizing. Don't care for this meeting? Tick **Continue without reviewing speaker names** and it runs straight through.

Expanding an unnamed voice shows why it needs review. To stop the meeting instead, use **Stop processing**; its audio is kept.

### Optional automatic voice matching

Enable **Settings → Processing → Automatically match known voices** to apply
strong native voiceprint matches during future identification runs. It is off
by default. The heuristics require unrounded similarity ≥ 0.80, a ≥ 0.05
lead over the runner-up, and ≥ 10 seconds of non-overlapping speech across two
distinct turns (each with ≥ 1.5 seconds of clean speech). Close candidates,
duplicate identity claims, short voices, missing/invalid evidence and incompatible
model profiles remain in review. Scores are not identity probabilities.

An unnamed voice whose best candidate scores ≥ 0.60 with the same lead shows
**Sounds like … · Confirm** on its row; one click assigns it as your own
confirmation. Unnamed voices with under 10 seconds of speech are listed under
**brief voices**, do not pause the meeting for review, and can still be named.

Names appear as **Auto-matched**, not **Confirmed**, even for similarity 1.00.
Expand the voice, listen and choose **Confirm this voice** to teach that profile;
use **Assign to** to correct it. Automatic matches never train themselves.
Confirmed assignments survive identification retries on the same diarization.
Changing the setting does not process old meetings, alter saved assignments or
undo prior matches. New diarization still resets run-local numeric labels.

### Notes before names

Enable **Settings → Processing → Generate notes before naming every voice** to
skip the pause. Processing carries on with speaker labels, and the notes and
action items refer to an unnamed voice by its exact `SPEAKER_00`-style label.
When you name that voice later, those labels are replaced in the notes, the
action-item text, owners and source quotes without regenerating anything, and
the previous notes are saved to notes history first. Names that are already in
the notes are never substituted. Saved weekly reports do not change.

A task whose owner was an unnamed voice is linked to the person you name, so it
counts as yours in **Actions** and **Weekly** when that person is you, even if
you rename yourself later.

Finished meetings stay in the Library with a quiet count of unnamed voices.
Open the meeting’s **Speakers** panel to name them whenever you like.
**Needs attention** lists speaker review only when processing is waiting for you.

After you name a voice in notes written with speaker labels, the notes panel
shows **Names changed. Regenerate notes to rewrite them with the new names?**
**Regenerate notes…** re-runs notes and action items only, after a
confirmation; the current version stays in notes history. The prompt goes away
once the notes are regenerated, and never appears for notes written when every
name was already known.

### Voiceprints

Only your own confirmations teach a voiceprint. **Settings → Organization →
Speakers** lists the roster; expand **Voiceprints** on a person to see when
their native voiceprint was last confirmed and from which source, and use
**Undo last voiceprint change** to revert the most recent one. Undo changes
future matching only; names already assigned in meetings stay as they are.
Merging two people keeps their native profiles.

## Notes and action items

*Editable, with provenance.*

Notes are structured into **Overview · Key Discussion Points · Decisions · Action Items · Follow-ups · Open Questions**, skipping empty sections. Opening/closing small talk is moved (not duplicated) into an **Off-topic Conversation** section at the end. Verbosity is a one-time **detail level** (concise / standard / detailed) that pins the target length in the prompt so different models don't drift.

On a wide window the sidebar stays visible across Library, Actions, Weekly and Settings. Drag either divider in the Library to adjust the panes. MeetingNotes remembers the widths on this Mac. You can also tab to a divider and use the arrow keys. Double-click or press Enter to reset it.

Open a meeting and choose **Focus** for more writing space. **Show Library** brings back both panes without closing your draft.

In **Notes → Edit**, choose **Formatted** to add headings, lists, checkboxes, emphasis or quotes. **Markdown** shows the source and a live preview. Switch between them while editing the same draft. For documents that cannot be converted faithfully, the editor opens the Markdown source. Save with ⌘S to write `summary.md`.

**Remembered terminology:** after a short correction such as **Salsa → SLSA**, an inline offer lets you remember the preferred spelling for the current group or all meetings. Rules suggest changes by default; automatic replacement in future generated text is opt-in. **Settings → Organization → Dictionary** shows a compact count and learning-offers toggle. Choose **Manage dictionary…** to search, filter by group, and add/edit/disable/delete rules in a dedicated scrollable dialog. The dictionary no longer pushes other settings down as it grows. This local dictionary and its correction history live in the library's existing `db.sqlite`; include that database with the meeting files when backing up the library.

The app keeps recovery drafts for both editors in the local library database. After an interruption, reopen the meeting to continue editing. Save or revert to clear the draft. If the saved summary changed in the meantime, compare the two versions before deciding which to keep.

### Find and replace

1. Select the text you want to fix, then click **Find & Replace** in Notes or Transcript (⌥⌘F). On wide windows, matches open beside the meeting. Choose **Center window** to expand the correction dialog or **Side by side** to see the source. In Notes, ⌘F also opens the dialog. In Transcript, ⌘F finds a place in the recording. Find & Replace picks up that search when no text is selected.
2. Type the corrected wording in **Replace with**. Each field accepts a single line of up to 240 characters. You can search without entering a replacement. Check **Delete matches** to explicitly remove text. History can search past corrections and **Use again** reopens one. Use **Match case** for exact capitalization or turn off **Whole words** to match part of a word.
3. Choose **Both**, **Notes**, or **Transcript**. The counts reflect matches that would change. Check the highlighted words in context. Enter and Shift+Enter move between matches while typing.
4. Choose **Replace this** (⌘Enter) for the highlighted match or **Replace all** for the entire scope. Uncheck any occurrences to skip them and choose **Replace selected**. For a single match, choose **Replace**.
5. Saved changes take effect immediately. Choose **Undo** right away or use **History** later. One Undo reverses the whole operation, including changes across both documents. Later overlapping edits can prevent Undo.

In **Edit** mode or with unsaved Notes changes, Find & Replace works on the draft alone. Use **Undo** inside the dialog to reverse the last replacement, then **Save** in the editor to keep your draft. Save or revert before correcting the transcript.

**Suggestions** lets you review corrections from your dictionary. A one-time replacement only changes this meeting. Use **Remember…** to save an eligible correction for future use. Editing a dictionary rule leaves past meetings intact.

Corrections preserve raw transcription, speaker labels and audio timing, and survive speaker renaming. Links and code are protected from replacement. Existing notes change in place. Action items stay unchanged. Leaving matches in Notes after changing the transcript can trigger a refresh warning. Updating all matching wording in both documents preserves any existing warning.

**Action items** are extracted from the notes and carry **provenance**: click one to jump to the exact line it came from. Edited the notes? Save edits, then choose **Review tasks from notes…** on the meeting’s Actions tab. Only additions start checked. Select any updates or removals you want, then apply. Matching tasks keep their completion and export history. Automatic processing adds new tasks and retains existing ones.

Deleting an individual task offers immediate **Undo**, preserving its identity, source, owner, due date, completion, and export metadata. Undo refuses to overwrite newer task changes.

### Export a PDF

Choose a document preset for PDF, Markdown or Google Docs. **Internal meeting notes** includes the full summary. **Executive briefing** includes overview, decisions and open questions. **Customer recap** includes overview and decisions. Select tasks explicitly for these last two presets. **Decisions only** excludes all tasks. Presets use section headings, so review the preview for sensitive wording. **Save as default** remembers this choice on your Mac.

Click **Export** in the meeting toolbar and choose **PDF**. Check the preview and, if you have edits, choose whether to save them first or use the last saved version. Select the tasks to include,
or choose **None** for notes only. Choose **Export PDF** and pick a save location.
The PDF includes the meeting date and duration when available. Use your PDF
reader’s bookmarks to jump to a heading. Markdown tables keep their column
alignment and repeat the header row when they continue on another page.

## Actions view

Choose **Repeated commitments** to find matching open task text and owners across meetings. Combine it with **Overdue** to see missed deadlines. Each occurrence stays separate. **Pending decisions** opens a paged list across all meetings with links to the source and Review.

*Every open action item, in one list.*

**Actions** (<kbd>⌘3</kbd>) lists the open action items from all meeting dates. Filter by owner (**My actions** or **Everyone**), by group (including **Ungrouped**) and by date (**Overdue**, **Next 7 days**, **No due date**). **My actions** needs **Settings → Organization → You are…** to be set. Checking an item off removes it from the list and offers **Undo**; **Snooze** moves its due date a week out; **Edit** changes its text, owner and due date. Items from a meeting that is being processed cannot be edited until it finishes. The list is live: saved weekly reports are not changed by it.

## Weekly view

*A Mon–Sun narrative.*

The **Weekly** view (<kbd>⌘2</kbd>) rolls up every meeting in the week: an LLM narrative (past weeks only), a **Themes** section synthesizing 3–6 topic threads that run *across* meetings (with clickable chips back to sources), open action items grouped by owner, and key decisions. Once generated, the **Saved report** is a permanent SQLite snapshot of all those sections. New weeks, meeting edits, task completion and speaker-name changes do not alter or regenerate it. Reopening and **Export to Markdown** use the saved report, even when the model is offline or source meetings have been removed. Only **Regenerate** replaces it with the latest inputs; a failed regeneration keeps the previous report.

If the week exceeds the model’s context limit, Weekly tries once more with shorter notes when possible. It keeps every meeting and all open actions in the request. The report and Markdown export indicate when the model used excerpts. If the shorter request still exceeds the limit, increase **Context length** in **Settings → Advanced** or load a model with a larger context, then choose **Try again**. You can leave Weekly during generation and return to follow progress.

Set **Settings → Organization → You are…** to pin *your* open action items to a "You" group at the top. The current week is intentionally narrative-free (it would go stale within hours); the structured rollup still updates live.

Weeks use your Mac's local Monday–Sunday calendar, including DST boundaries. Current-week tasks support checkboxes, owner/due-date edits and **Snooze 1 week**; failed saves roll back and offer Retry. Saved reports show historical, read-only actions: use their source-meeting links to manage current tasks. Mine/Overdue/Due this week filters in saved reports use the snapshot date rather than changing as time passes. Concurrent generation requests share one owner, and source changes during generation are rejected without overwriting the previous report.

Reports generated by older versions retain their original overview, themes, decisions and generation date. Because those versions did not save meeting/action sections, those sections are frozen from the available data on first opening after upgrading, with a notice in the report. Regenerate if you want a new report wholly based on current inputs.

## Progress, search & playback

- **Process without a blocking popup** — select recordings and choose **Process** to queue only the selected meetings that are still pending. Progress stays inline; unsuccessful starts remain selected for retry. Processing and speaker-review rows open their detail view even when other meetings are selected; use their checkboxes for explicit selection.
- The Library and **Needs attention** inbox share one scroll area, including at smaller window sizes and higher zoom. Stage refreshes preserve the scroll position, and active capture controls remain above the scrolling area. Routine queue messages disappear automatically. Delete and re-run confirmations still protect operations that replace or remove results.
- **Separate speech progress** — transcription and voice analysis each report their own progress. They run in parallel; for a meeting of an hour or longer, or when free memory is under 2 GB, they run one after the other to save memory.
- **Learned ETAs** — the app records how long each stage takes on *your* machine, bucketed by transcript size, and shows "elapsed · ~estimate" with a "running long" cue. A rough estimate appears after a single run.
- **Permanent status bar** at the bottom shows the in-flight run from any view (`Summarizing "…" — 17s · ~3m · 2 queued`), or `Ready` when idle.
- <kbd>⌘K</kbd> opens a global search across titles, notes, and transcript text. Type a question and press <kbd>Shift</kbd>+<kbd>Enter</kbd> (or click **Ask**) for an answer from your summary model, with numbered links to the meetings it came from. See [Asking your meetings](#asking-your-meetings).
- **Keyboard** — <kbd>j</kbd> / <kbd>k</kbd> move between meetings in both Library views and <kbd>Enter</kbd> opens the highlighted one. <kbd>⌘1</kbd> Library, <kbd>⌘2</kbd> Weekly, <kbd>⌘3</kbd> Actions. In the notes editor <kbd>⌘S</kbd> saves; <kbd>Tab</kbd> indents, and <kbd>Esc</kbd> then <kbd>Tab</kbd> leaves the editor.
- Click the purple **processing card** in the Library to open the current meeting in the reader. The progress bar measures audio transcribed. **Pause after current** lets this meeting finish and holds the next one until you choose **Resume**. Click the queued count to preview the next meetings. **Clear queue…** asks before removing waiting meetings and keeps their recordings.
- Open a waiting meeting from the queued count or Library and choose **Remove from queue…** to skip just that meeting. Its recording stays in the Library.
- **Stop processing…** targets the running meeting. Find it in that meeting’s header, on the queue card or in the status bar when working elsewhere. Confirm to keep the audio and return the meeting to Pending.
- To delete one or several recordings, choose **Delete…** and check the running and queued counts. Confirming stops those meetings before moving them to **Recently deleted** for 30 days. External exports and cloud copies remain. If a restore destination is occupied, move the conflicting file aside before retrying.
- **Find in transcript** marks every match inside the lines. <kbd>Esc</kbd> or the clear button empties the search.
- **Actions** — see [Actions view](#actions-view). Overdue tasks are flagged.
- **Prepare next meeting** (a group's **⋯** menu in the Library) lists open actions with check-off, the decisions and open questions from recent notes, and template sections such as *Topics for Next Time* and *Blockers*. **Copy Markdown** copies the brief; **Open in Actions** shows the group's full task list.
- **Obsidian sync** problems (vault unavailable, notes paused by an edit in Obsidian) appear in **Needs attention**. Notes history and the Obsidian conflict review show a line-by-line diff.
- Both Library and global search share date/week, speaker, task ownership, status, source, recovery-warning, and notes/transcript filters. Filters apply before result limits; chips remove them individually. Named filters explicitly save their query locally. Cancelled, incomplete, limited, and failed searches do not masquerade as complete results.
- **Click-to-play transcript** — timestamps seek the sticky audio player, which survives tab switches so you can listen while editing.
- Large timestamped transcripts render a bounded variable-height window on the existing scrollbar. **Find in transcript** / <kbd>⌘F</kbd>, full-copy and export still cover the whole text. Playback follows the active row unless you scroll manually; explicit seeks and search matches can reach unmounted passages. Per-line and Grouped views retain whole-text corrections and speaker colors.
- **Needs attention** — review interrupted recordings, processing failures, required speaker review and recordings ready to process. **View all** or **+N more** opens the entire backlog with bounded pages.

## Notes templates

A template sets which sections the notes have for a kind of meeting. Six are built in:

| Template | Sections it adds |
| --- | --- |
| **General** (default) | Key Discussion Points, Follow-ups, Open Questions |
| **1:1** | Updates, Feedback and Growth, Blockers and Support Needed, Topics for Next Time |
| **Standup** | Progress, Planned Next, Blockers, each per person |
| **Customer call** | Customer Context, Needs and Pain Points, Objections and Risks, Next Steps, Open Questions |
| **Interview** | Candidate Background, Strengths, Concerns, Notable Answers, Open Questions |
| **Decision review** | Options Considered, Trade-offs, Risks and Mitigations, Open Questions |

Every template keeps **Overview**, **Decisions**, **Action Items** and **Off-topic Conversation**, because action-item extraction, the Weekly view and exports rely on them.

- **For a group:** Settings → Processing → **Notes template by group**. Meetings in that group use it from then on.
- **For one meeting:** the meeting page's **Processing** menu → **Notes template**. *Automatic* follows the group.

Choosing a template never rewrites notes that already exist. To apply it to a finished meeting, pick the template and then use **Processing ▾ → Re-run from… → Notes and action items only**; the previous notes are kept in notes history. Templates are built in and cannot be edited yet.

## The meeting page

Notes, transcript and action items fill the page. The header shows the meeting's date and length and holds two controls:

- **Processing** lists the models that produced the notes and the three re-run options: from transcription, from speaker separation, or notes and action items only. Each asks for confirmation before replacing results. A recording that has never been processed shows **Process recording** here instead.
- The **panel button** beside it hides or shows the speakers and export rail, so a finished meeting can be read at full width. The choice is remembered.

Above the tabs, **Ask about this meeting** answers a question from this meeting's notes and transcript only; see [Asking your meetings](#asking-your-meetings).

In the speakers rail, voices that need review are always listed in full. When more than four voices are already named, they fold into one **N named voices** row; **Show all** expands it.

## Splitting a recording that holds two meetings

If you forget to stop recording and walk into the next meeting, one recording holds both. On the meeting page, open the **⋯** menu and choose **Split recording…**. It is available when the meeting is not being processed and the recording is at least two minutes long.

The dialog suggests where the second meeting may start:

- **speakers change**: the people talking before that point are not the ones talking after it. This comes from speaker separation, so it needs a processed meeting.
- **calendar meeting ended**: the calendar event the recording started in was scheduled to end there.

Suggestions can be wrong (speaker labels sometimes change partway through an ordinary meeting), so nothing is split until you confirm. Pick a suggestion or type the time the second meeting starts as h:mm:ss. Below it, the transcript lines from the 90 seconds before and after the point are shown with the cut marked, so you can read where it falls. The point must be at least one minute from the start and the end.

**Split into two meetings** then:

1. cuts the recording, and the microphone and app tracks when they exist, into two new recordings in the same folder, without re-encoding. Because nothing is re-encoded, the cut lands on the nearest audio frame, so it can be off by up to about 20 ms. The second one's start time is the original start plus the split point. A microphone or app track that stopped before the split point has no copy in part 2;
2. creates two meetings from them, both processed again from scratch: transcript, speakers, notes and action items are made anew for each part, and voices are identified again as for any new recording. A title you set yourself is kept for part 1 and becomes "*title* (part 2)" for part 2; automatic titles stay automatic. Both keep the group, and part 1 keeps the calendar event;
3. moves the original meeting, with its recording and transcript, to **Recently deleted**, where you can restore it for 30 days.

You land on part 1; the confirmation offers **Open part 2**. If anything fails before the original is moved, or the app quits partway, the new files and meetings are removed (at the next launch, after a quit) and the original is left as it was. While a split runs, the meeting cannot be processed or re-run.

Restoring the original from **Recently deleted** does not remove the two meetings made from it; the confirmation says so. Part 1 keeps its copy of the calendar event, so after a restore both the original and part 1 show it.

Each suggestion shows how far into the recording it is and the time of day, for example *1:28:38 in · 12:29 PM — speakers change*.

When a finished meeting looks like two meetings, the meeting page shows **This recording may contain two meetings** with **Review split…**. That needs a clear change of speakers in a recording of 35 minutes or more, with at least ten minutes on each side, at a time of day within three minutes of the hour or half hour, or within two minutes of when the calendar event ended. A meeting that simply ran past its calendar end does not show it. The notice only opens the dialog. **Dismiss** hides it for that meeting.

## Asking your meetings

Ask a question in plain words and get a short answer with numbered sources. The answer is written only from passages of your notes and transcripts; when nothing relevant is found it says so instead of guessing.

- **Across the library:** <kbd>⌘K</kbd>, type the question, <kbd>Shift</kbd>+<kbd>Enter</kbd> or **Ask**. A source opens its meeting, at the quoted moment for a transcript passage.
- **Across filtered meetings:** with search filters set (dates or week, speaker, status, tasks, source, warnings), Ask uses only the meetings those filters allow, by the same rules as the result list. The answer starts with the scope, for example *Asked across 12 meetings in week 2026-W46, with Alice*. The notes/transcript filter limits the passages to notes or transcripts.
- **Inside one meeting:** on the meeting page, type in **Ask about this meeting** and press <kbd>Enter</kbd>. It appears once the meeting has notes or a transcript. A transcript source seeks the player to that moment without leaving the page; a notes source switches to the Notes tab. If the meeting does not cover it, the answer says it was not found in this meeting. <kbd>Esc</kbd> closes the answer.

Each answer ends with where the model ran. With LM Studio or Ollama managed by the app, or an external endpoint on `localhost`, `127.0.0.1` or `[::1]`, it ran on this Mac. With any other endpoint, the answer names the host your question and the quoted passages were sent to. When no passage matched, nothing is sent.

Questions and answers are not saved or logged. Leaving the answer, asking something else, or closing the window stops a question still being answered.
