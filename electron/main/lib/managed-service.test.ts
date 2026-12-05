import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { ManagedService, killPortCommand, type ProbeResult } from './managed-service.js';

describe('killPortCommand', () => {
  it('targets only the LISTENER on the port, never client connections', () => {
    // Regression for the self-SIGKILL crash: `lsof -i :PORT` matches both
    // ends of every socket, so it also returned the Electron main process
    // (which holds a keep-alive client connection to the sidecar /health
    // endpoint) — and `kill -9` took down the whole app. The command must
    // restrict to listening sockets.
    const cmd = killPortCommand(8765);
    expect(cmd).toContain('8765');
    expect(cmd).toContain('-sTCP:LISTEN');
    // Must NOT use the broad both-ends selector that matched clients.
    expect(cmd).not.toMatch(/-ti?\s*:8765/);
    expect(cmd).not.toMatch(/-i\s+:8765/);
  });
});

function fakeProc(): EventEmitter & {
  kill: (sig?: string) => void;
  pid: number;
  stdout: EventEmitter;
  stderr: EventEmitter;
} {
  const ee = new EventEmitter() as EventEmitter & {
    kill: (sig?: string) => void;
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  ee.stdout = new EventEmitter();
  ee.stderr = new EventEmitter();
  ee.kill = () => setImmediate(() => ee.emit('exit', 0, null));
  ee.pid = 12345;
  return ee;
}

const noProbe = async (): Promise<ProbeResult> => ({ ok: false });
const okProbe = async (): Promise<ProbeResult> => ({ ok: true });

const baseLaunch = (): { cmd: string; args: string[] } => ({ cmd: '/bin/true', args: [] });

describe('ManagedService launcher handoff', () => {
  afterEach(() => vi.useRealTimers());

  it('coalesces starts and waits for health without restarting a successful launcher', async () => {
    vi.useFakeTimers();
    let healthy = false;
    const proc = fakeProc();
    const kill = vi.spyOn(proc, 'kill');
    const spawn = vi.fn(() => {
      queueMicrotask(() => proc.emit('exit', 0, null));
      return proc as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'launcher', port: 9200, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: true, healthProbe: async () => ({ ok: healthy }),
      restartDelayMs: 10, startupTimeoutMs: 100, startupPollIntervalMs: 5,
    });
    let ready = false;
    const starting = Promise.all([svc.ensureReady(), svc.ensureReady()]).then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(30);
    expect(ready).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    healthy = true;
    await vi.advanceTimersByTimeAsync(5);
    await starting;
    expect(svc.isRunning()).toBe(true);
    await svc.ensureReady();
    expect(spawn).toHaveBeenCalledTimes(1);
    await svc.stop();
    expect(kill).not.toHaveBeenCalled();
    expect(svc.isRunning()).toBe(false);
  });

  it('adopts the daemon when health succeeds before the launcher exits', async () => {
    vi.useFakeTimers();
    const proc = fakeProc();
    const spawn = vi.fn(() => proc as unknown as ChildProcess);
    let probes = 0;
    const svc = new ManagedService({
      name: 'launcher', port: 9201, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: true, healthProbe: async () => ({ ok: ++probes > 1 }),
      restartDelayMs: 10,
    });
    await svc.ensureReady();
    proc.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(30);
    expect(svc.isRunning()).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    await svc.stop();
  });

  it.each([
    { launcherExitsOk: true, code: 7, signal: null },
    { launcherExitsOk: true, code: null, signal: 'SIGTERM' },
    { launcherExitsOk: false, code: 0, signal: null },
  ])('rejects a failed/signaled launcher or an exited ordinary daemon: %j', async (exit) => {
    const spawn = vi.fn(() => {
      const proc = fakeProc();
      queueMicrotask(() => proc.emit('exit', exit.code, exit.signal));
      return proc as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'launcher', port: 9202, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: exit.launcherExitsOk, healthProbe: noProbe,
      maxRestarts: 0, startupTimeoutMs: 100, startupPollIntervalMs: 5,
    });
    await expect(svc.ensureReady()).rejects.toThrow('process exited before becoming healthy');
    expect(spawn).toHaveBeenCalledTimes(1);
    await svc.stop();
  });

  it('times out after bounded attempts when a successful launcher never becomes healthy', async () => {
    const spawn = vi.fn(() => {
      const proc = fakeProc();
      queueMicrotask(() => proc.emit('exit', 0, null));
      return proc as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'launcher', port: 9203, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: true, healthProbe: noProbe,
      startupMaxAttempts: 2, startupAttemptTimeoutMs: 20, startupPollIntervalMs: 5,
      restartDelayMs: 0,
    });
    await expect(svc.ensureReady()).rejects.toThrow('after 2 attempt(s)');
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(svc.isRunning()).toBe(false);
    await svc.stop();
  });

  it('does not adopt a daemon after stop cancels launcher startup', async () => {
    vi.useFakeTimers();
    let healthy = false;
    const spawn = vi.fn(() => {
      const proc = fakeProc();
      queueMicrotask(() => proc.emit('exit', 0, null));
      return proc as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'launcher', port: 9204, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: true, healthProbe: async () => ({ ok: healthy }),
      startupTimeoutMs: 100, startupPollIntervalMs: 5,
    });
    const starting = svc.ensureReady().then(() => 'ready', () => 'stopped');
    await vi.advanceTimersByTimeAsync(5);
    await svc.stop();
    healthy = true;
    await vi.advanceTimersByTimeAsync(10);
    expect(await starting).toBe('stopped');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(svc.isRunning()).toBe(false);
  });

  it('ignores a health probe that succeeds after stop while the probe is in flight', async () => {
    vi.useFakeTimers();
    let finishProbe!: (result: ProbeResult) => void;
    let calls = 0;
    const spawn = vi.fn(() => {
      const proc = fakeProc();
      queueMicrotask(() => proc.emit('exit', 0, null));
      return proc as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'launcher', port: 9205, spawn, resolveLaunch: baseLaunch,
      launcherExitsOk: true,
      healthProbe: () => ++calls === 1 ? Promise.resolve({ ok: false })
        : new Promise<ProbeResult>((resolve) => { finishProbe = resolve; }),
    });
    const starting = svc.ensureReady().then(() => 'ready', () => 'stopped');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    await svc.stop();
    finishProbe({ ok: true });
    expect(await starting).toBe('stopped');
    expect(svc.isRunning()).toBe(false);
  });
});

describe('ManagedService.ensureReady', () => {
  it('spawns and waits for /health to return ok', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    let probeCalls = 0;
    const probe = async (): Promise<ProbeResult> => {
      probeCalls += 1;
      // First call (pre-flight adoption): not ok, fall through to spawn.
      // Subsequent (post-spawn poll): ok on the 3rd total call.
      return { ok: probeCalls >= 3 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9000,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });

  it('coalesces concurrent ensureReady() calls into one start', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    let probeCalls = 0;
    const probe = async (): Promise<ProbeResult> => {
      probeCalls += 1;
      return { ok: probeCalls >= 3 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9001,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      startupPollIntervalMs: 5,
    });
    await Promise.all([svc.ensureReady(), svc.ensureReady(), svc.ensureReady()]);
    expect(spawn).toHaveBeenCalledTimes(1);
    await svc.stop();
  });

  it('adopts an externally-running instance instead of spawning', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    const svc = new ManagedService({
      name: 'test',
      port: 9002,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: okProbe,
    });
    await svc.ensureReady();
    expect(spawn).not.toHaveBeenCalled();
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });

  it('does not kill an externally-owned instance on stop()', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    const svc = new ManagedService({
      name: 'test',
      port: 9003,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: okProbe,
    });
    await svc.ensureReady();
    await svc.stop();
    // No proc was ever spawned → no kill is needed; verify spawn wasn't called.
    expect(spawn).not.toHaveBeenCalled();
  });

  it('build_id mismatch kills the squatter and respawns', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    const killOnPort = vi.fn(async () => {});
    let calls = 0;
    const probe = async (): Promise<ProbeResult> => {
      calls += 1;
      // Pre-flight reports a stale build_id; later post-spawn polls return ok.
      if (calls === 1) return { ok: true, buildId: 'stale-abc' };
      return { ok: calls >= 3 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9004,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      expectedBuildId: () => 'fresh-xyz',
      killOnPort,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    expect(killOnPort).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    await svc.stop();
  });
});

describe('ManagedService idle shutdown', () => {
  it('stops the process after idleShutdownMs of no ensureReady calls', async () => {
    const proc = fakeProc();
    const spawn = vi.fn(() => proc as unknown as ChildProcess);
    const stoppedPromise = new Promise<void>((resolve) => proc.on('exit', () => resolve()));
    const svc = new ManagedService({
      name: 'test',
      port: 9005,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: async () => ({ ok: true }),
      idleShutdownMs: 30,
      startupPollIntervalMs: 5,
    });
    // External instance — adopted, not spawned. To test the timer firing
    // a real stop on a spawned process, force spawn by failing pre-probe.
    let calls = 0;
    const probeFailingFirst = async (): Promise<ProbeResult> => {
      calls += 1;
      return { ok: calls >= 2 }; // pre-flight fails, post-spawn succeeds
    };
    const svc2 = new ManagedService({
      name: 'test2',
      port: 9006,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probeFailingFirst,
      idleShutdownMs: 30,
      startupPollIntervalMs: 5,
    });
    await svc2.ensureReady();
    expect(svc2.isRunning()).toBe(true);
    // Wait past the idle threshold.
    await new Promise((r) => setTimeout(r, 80));
    await stoppedPromise;
    expect(svc2.isRunning()).toBe(false);
    await svc.stop();
  });

  it('idle timer resets on each ensureReady()', async () => {
    const proc = fakeProc();
    const spawn = vi.fn(() => proc as unknown as ChildProcess);
    let calls = 0;
    const probe = async (): Promise<ProbeResult> => {
      calls += 1;
      return { ok: calls >= 2 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9007,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      idleShutdownMs: 50,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    // Tap ensureReady well within the idle window — the timer should
    // reset, the process should still be alive after the original
    // window would have expired.
    await new Promise((r) => setTimeout(r, 30));
    await svc.ensureReady();
    await new Promise((r) => setTimeout(r, 30));
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });

  it('touch() resets the idle timer without probing (a long streamed answer)', async () => {
    const proc = fakeProc();
    const spawn = vi.fn(() => proc as unknown as ChildProcess);
    let calls = 0;
    const probe = async (): Promise<ProbeResult> => {
      calls += 1;
      return { ok: calls >= 2 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9020,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      idleShutdownMs: 80,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    const probesAfterStart = calls;
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 40));
      svc.touch();
    }
    // 160 ms since ensureReady, twice the idle window, and still up.
    expect(svc.isRunning()).toBe(true);
    expect(calls).toBe(probesAfterStart);
    await svc.stop();
    svc.touch(); // no-op once stopped: must not re-arm a timer
    expect(svc.isRunning()).toBe(false);
  });

  it('idleShutdownMs <= 0 disables the timer', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    let calls = 0;
    const probe = async (): Promise<ProbeResult> => {
      calls += 1;
      return { ok: calls >= 2 };
    };
    const svc = new ManagedService({
      name: 'test',
      port: 9008,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      idleShutdownMs: 0,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    await new Promise((r) => setTimeout(r, 60));
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });
});

describe('ManagedService restart logic', () => {
  it('restarts on unexpected exit, up to max retries', async () => {
    let procs = 0;
    const spawn = vi.fn(() => {
      procs += 1;
      const p = fakeProc();
      // Simulate the child exiting before /health ever returns ok.
      setImmediate(() => p.emit('exit', 1, null));
      return p as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'test',
      port: 9009,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: noProbe,
      maxRestarts: 2,
      restartDelayMs: 0,
      startupTimeoutMs: 50,
      startupPollIntervalMs: 10,
    });
    // ensureReady will reject because the process keeps exiting.
    await svc.ensureReady().catch(() => {});
    // Allow scheduled restarts to fire.
    await new Promise((r) => setTimeout(r, 100));
    expect(procs).toBe(3); // initial + 2 retries
    await svc.stop();
  });

  it('kills a wedged (alive-but-never-healthy) process and respawns within the attempt budget', async () => {
    // Repro of the production failure: whisper loads the model but /health
    // never greens, and the process does NOT exit — so the exit-driven
    // restart never fires. With startupMaxAttempts > 1 we must kill the
    // wedged process and cold-start again.
    let spawnCount = 0;
    const spawn = vi.fn(() => {
      spawnCount += 1;
      return fakeProc() as unknown as ChildProcess; // stays alive until explicitly killed
    });
    const probe = async (): Promise<ProbeResult> => ({ ok: spawnCount >= 2 });
    const svc = new ManagedService({
      name: 'wedged',
      port: 9100,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      startupMaxAttempts: 2,
      startupAttemptTimeoutMs: 40,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    expect(spawn).toHaveBeenCalledTimes(2); // wedged first, healthy respawn
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });

  it('throws after exhausting the attempt budget when never healthy', async () => {
    const spawn = vi.fn(() => fakeProc() as unknown as ChildProcess);
    const svc = new ManagedService({
      name: 'never',
      port: 9101,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: noProbe,
      startupMaxAttempts: 3,
      startupAttemptTimeoutMs: 20,
      startupPollIntervalMs: 5,
    });
    await expect(svc.ensureReady()).rejects.toThrow(/not ready within .* 3 attempt/);
    expect(spawn).toHaveBeenCalledTimes(3);
    await svc.stop();
  });

  it('does not auto-restart the process it intentionally kills between attempts', async () => {
    // The exit fired by the deliberate kill must NOT trip scheduleRestart,
    // or we would spawn a third, racing process.
    let spawnCount = 0;
    const spawn = vi.fn(() => {
      spawnCount += 1;
      return fakeProc() as unknown as ChildProcess;
    });
    const probe = async (): Promise<ProbeResult> => ({ ok: spawnCount >= 2 });
    const svc = new ManagedService({
      name: 'norace',
      port: 9102,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      startupMaxAttempts: 2,
      startupAttemptTimeoutMs: 40,
      startupPollIntervalMs: 5,
      maxRestarts: 5,
      restartDelayMs: 0,
    });
    await svc.ensureReady();
    // Give any spurious scheduled restart a chance to fire.
    await new Promise((r) => setTimeout(r, 40));
    expect(spawn).toHaveBeenCalledTimes(2);
    await svc.stop();
  });

  it('ensureReady awaits an in-flight stop, then respawns fresh (idle-shutdown race)', async () => {
    // Repro of failure #3: the idle timer's stop() is mid-flight when a new
    // ensureReady arrives. It must wait for the teardown to finish and then
    // cold-start, not poll the dying process.
    let serverUp = false;
    let spawnCount = 0;
    const spawn = vi.fn(() => {
      spawnCount += 1;
      const p = fakeProc();
      serverUp = true;
      p.on('exit', () => {
        serverUp = false;
      });
      return p as unknown as ChildProcess;
    });
    const probe = async (): Promise<ProbeResult> => ({ ok: serverUp });
    const svc = new ManagedService({
      name: 'race',
      port: 9103,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: probe,
      startupPollIntervalMs: 5,
    });
    await svc.ensureReady();
    expect(spawnCount).toBe(1);
    // Kick off a stop and an ensureReady in the same tick — the race.
    const stopping = svc.stop();
    const reready = svc.ensureReady();
    await Promise.all([stopping, reready]);
    expect(spawnCount).toBe(2); // respawned fresh rather than adopting a corpse
    expect(svc.isRunning()).toBe(true);
    await svc.stop();
  });

  it('flags port conflict and stops restart loop on EADDRINUSE without an adoptable instance', async () => {
    let procs = 0;
    const spawn = vi.fn(() => {
      procs += 1;
      const p = fakeProc();
      setImmediate(() => {
        p.stderr.emit('data', Buffer.from('ERROR: [Errno 48] address already in use'));
        p.emit('exit', 1, null);
      });
      return p as unknown as ChildProcess;
    });
    const svc = new ManagedService({
      name: 'test',
      port: 9010,
      spawn,
      resolveLaunch: baseLaunch,
      healthProbe: noProbe,
      maxRestarts: 5,
      restartDelayMs: 0,
      startupTimeoutMs: 50,
      startupPollIntervalMs: 10,
    });
    await svc.ensureReady().catch(() => {});
    await new Promise((r) => setTimeout(r, 60));
    expect(procs).toBe(1); // never restarted
    expect(svc.hasPortConflict()).toBe(true);
    await svc.stop();
  });
});
