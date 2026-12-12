# Three-pane Library for MeetingNotes 1.26

The approved desktop layout keeps navigation, a searchable meeting list and the selected meeting together. The reader should emphasize the meeting title and notes, with recording, editing, review and export reachable from the window. Narrow windows use the existing history and full-width detail flow. Preserve paging, grouping, selection, local processing and personal notes.

1. Update compatible dependencies and packaging metadata. Check support ranges, native SQLite rebuilds, renderer builds, lint and the app's Node 22 test runner.
2. In App, LibraryView, LibraryRow and MeetingDetailView, share the existing navigation and stores across the three panes. Verify keyboard selection, dark and light appearances, group navigation, recording controls and resizing with synthetic meetings.
3. Protect drafts on exit, prevent stale search and skipped matches, handle import name collisions, and measure transcript grouping. Remove unused code only after checking production, scripts and benchmark consumers.
4. Run the project Tart suite against the integrated tree. Build versioned macOS artifacts, verify signing and a synthetic packaged launch, push the work branch and install with rollback available. Preserve active recordings and the user's library. No release publication.

The implementing agent owns the focused checks and integrated verification. Any remaining compatibility pins and live-device coverage gaps belong in the delivery report.
