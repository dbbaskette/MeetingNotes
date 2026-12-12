import Foundation

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--waveform" {
  do {
    FileHandle.standardOutput.write(try waveform(CommandLine.arguments[2]))
    exit(0)
  } catch { exit(1) }
}

let cmd = Command.parse(CommandLine.arguments)

switch cmd {
case .record(let opts):
  let recorder = Recorder(opts: opts)
  do {
    try recorder.start()
  } catch {
    StatusEvent.error("start failed: \(error.localizedDescription)")
  }
  // Wait for SIGTERM. Block forever; signal handler exits.
  let sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
  sigterm.setEventHandler {
    Task {
      await recorder.stop()
      StatusEvent.exitAfterFlush(0)
    }
  }
  sigterm.resume()
  signal(SIGTERM, SIG_IGN)  // let DispatchSource handle it

  let sigint = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
  sigint.setEventHandler {
    Task {
      await recorder.stop()
      StatusEvent.exitAfterFlush(0)
    }
  }
  sigint.resume()
  signal(SIGINT, SIG_IGN)

  // Parent died → stop and exit cleanly (orphan recovery).
  ParentWatch.onParentExit {
    Task {
      StatusEvent.emit(["event": "parent_exited"])
      await recorder.stop()
      StatusEvent.exitAfterFlush(0)
    }
  }

  // Idle-stop safety net: if no audio for N seconds, stop. Prevents a
  // hard-killed parent (kernel panic) from leaving us recording silence
  // forever. Recorder updates lastSignalAt every time it writes a buffer.
  let idleTimer = DispatchSource.makeTimerSource(queue: .global())
  idleTimer.schedule(deadline: .now() + 60, repeating: 60)
  idleTimer.setEventHandler {
    if Date().timeIntervalSince(recorder.lastSignalSeen()) > Double(opts.idleStopSeconds) {
      Task {
        StatusEvent.emit(["event": "idle_stop"])
        await recorder.stop()
        StatusEvent.exitAfterFlush(0)
      }
    }
  }
  idleTimer.resume()

  dispatchMain()

case .calendar(let sub):
  CalendarTool.run(sub)
case .probePermissions:
  StatusEvent.emit([
    "event": "permissions",
    "mic": Permissions.microphone().rawValue,
    "audio_capture": Permissions.audioCapture().rawValue,
  ])
case .listAudioProcesses:
  let procs = ProcessList.enumerate().map { p -> [String: Any] in
    var out: [String: Any] = ["pid": Int(p.pid)]
    if let b = p.bundleID { out["bundle_id"] = b }
    if let n = p.name { out["name"] = n }
    // A helper process inherits meeting-app status from its owning app, so a
    // Zoom/Teams audio helper still gets the MEETING badge in the picker.
    let meetingIds = [p.bundleID, p.ownerBundleID].compactMap { $0 }
    out["is_meeting_app"] = meetingIds.contains { MEETING_APP_BUNDLE_IDS.contains($0) }
    out["is_running_output"] = p.isRunningOutput
    out["is_user_app"] = p.ownerPid != nil
    if let op = p.ownerPid { out["owner_pid"] = Int(op) }
    if let ob = p.ownerBundleID { out["owner_bundle_id"] = ob }
    if let on = p.ownerName { out["owner_name"] = on }
    return out
  }
  StatusEvent.emit(["event": "processes", "items": procs])
}

// One-shot commands fall through to here and the process ends. Events are
// written on a background queue, so drain it first or the parent reads nothing.
StatusEvent.flush()
