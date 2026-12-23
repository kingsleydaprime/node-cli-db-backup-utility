import { spawn, type ChildProcess } from 'child_process';

const running = new Set<ChildProcess>();

/** Stop any tool still running, for when we are interrupted ourselves. */
export function killRunningTools(): void {
  for (const child of running) child.kill('SIGTERM');
}

interface RunOptions {
  /** Extra environment variables, e.g. PGPASSWORD. */
  env?: Record<string, string>;
  /** Text written to the tool's stdin, e.g. a password. */
  input?: string;
}

/**
 * Run a program and return its stdout. There is no shell involved: every
 * argument reaches the program exactly as given. Args are visible to other
 * users on the machine (`ps`), so secrets must go in `env` or `input`.
 */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    running.add(child);

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000); // the end is where the error is
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      running.delete(child);
      reject(error.code === 'ENOENT'
        ? new Error(`${command} is not installed or not on your PATH`)
        : error);
    });
    child.on('close', (code, signal) => {
      running.delete(child);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} failed (${signal ?? `exit code ${code}`})\n${stderr.trim()}`));
    });

    // The tool may exit without reading stdin; its exit code tells the story.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
}
