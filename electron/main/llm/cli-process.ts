import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export interface CliOptions {
  home: string;
  directories: string[];
  timeoutMs: number;
}

export function cliDefaults(): CliOptions {
  const home = os.homedir();
  return {
    home, timeoutMs: 300_000,
    directories: [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/Applications/Codex.app/Contents/Resources'],
  };
}

export class CliFailure extends Error {}

// Never forward native exceptions, arguments, provider diagnostics or raw output
// to IPC or pipeline logs. Even a failed command may echo the entire prompt.
export async function invokeCli(executable: string, args: string[], options: CliOptions,
  signal?: AbortSignal, input?: string, codexHome?: string) {
  signal?.throwIfAborted();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-summary-'));
  try {
    signal?.throwIfAborted();
    return await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd, detached: true, stdio: 'pipe',
        env: {
          HOME: options.home, TMPDIR: cwd, LANG: 'en_US.UTF-8',
          PATH: [...options.directories, '/usr/bin', '/bin'].join(':'),
          ...(codexHome ? { CODEX_HOME: codexHome } : { CLAUDE_CODE_SAFE_MODE: '1' }),
        },
      });
      let failure: Error | undefined;
      let force: NodeJS.Timeout | undefined;
      function terminate(sig: NodeJS.Signals) {
        if (!child.pid) return;
        try { process.kill(-child.pid, sig); } catch { /* already exited */ }
      }
      function stop(error: Error) {
        if (failure) return;
        failure = error;
        terminate('SIGTERM');
        force = setTimeout(() => terminate('SIGKILL'), 800);
      }
      const abort = () => stop(new CliFailure('Processing cancelled.'));
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => stop(new CliFailure('The CLI timed out. Check your sign-in and try again.')),
        input === undefined ? 12_000 : options.timeoutMs);
      let bytes = 0;
      const out: Buffer[] = [], err: Buffer[] = [];
      const failed = () => stop(new CliFailure('Could not run the CLI. Check the installation.'));
      for (const [stream, chunks] of [[child.stdout, out], [child.stderr, err]] as const) {
        stream.on('error', failed);
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4_194_304) stop(new CliFailure('The CLI response was too large.'));
          else chunks.push(chunk);
        });
      }
      child.on('error', failed);
      child.stdin.on('error', failed);
      child.once('close', code => {
        signal?.removeEventListener('abort', abort);
        clearTimeout(timer);
        clearTimeout(force);
        if (failure) {
          terminate('SIGKILL');
          reject(failure);
        } else resolve({ ok: code === 0, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
      });
      child.stdin.end(input);
    });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}
