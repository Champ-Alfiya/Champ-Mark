/** subprocess.Popen / subprocess.run equivalents with Python's return codes (-signal when killed) and error wording. */
import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { constants } from "node:os";
import { pyRepr } from "../views/results/pyjson";
import { PyError } from "./pyval";

export type Out = "ignore" | "pipe" | number;   // DEVNULL, capture_output, or an open file descriptor

export interface Popen {
  child: ChildProcess;
  /** proc.wait(): the return code (negative signal number if a signal ended it). */
  done: Promise<number>;
  terminate(): void;
  kill(): void;
}

/** subprocess.Popen(cmd, cwd=..., stdout=..., stderr=...). `stderr: "stdout"` is subprocess.STDOUT. Throws like Python
 *  (FileNotFoundError) when the program can't be started. */
export function popen(cmd: string[], opts: { cwd: string; stdout: Out; stderr: Out | "stdout" }): Popen {
  const stderr = opts.stderr === "stdout" ? opts.stdout : opts.stderr;
  const stdio: StdioOptions = ["ignore", opts.stdout, stderr];
  const child = spawn(cmd[0]!, cmd.slice(1), { cwd: opts.cwd, stdio });
  let spawnErr: Error | null = null;
  const done = new Promise<number>((res, rej) => {
    child.once("error", (e: any) => { spawnErr = e; rej(new PyError(`[Errno 2] No such file or directory: '${e.path ?? cmd[0]}'`)); });
    child.once("close", (code, sig) => { if (!spawnErr) res(code ?? -((constants.signals as Record<string, number>)[sig ?? "SIGKILL"] ?? 9)); });
  });
  if (opts.stdout === "pipe") child.stdout?.resume();   // capture_output: read and drop
  if (stderr === "pipe") child.stderr?.resume();
  done.catch(() => {});
  return { child, done, terminate: () => { child.kill("SIGTERM"); }, kill: () => { child.kill("SIGKILL"); } };
}

/** proc.wait(timeout): resolves the return code, or rejects with a timeout marker. */
export function waitFor(p: Popen, timeoutS: number): Promise<number | "timeout"> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => res("timeout"), timeoutS * 1000);
    p.done.then((rc) => { clearTimeout(t); res(rc); }, (e) => { clearTimeout(t); rej(e); });
  });
}

/** subprocess.run(cmd, ..., timeout=N): on timeout the child is killed and TimeoutExpired is raised. */
export async function run(cmd: string[], opts: { cwd: string; stdout: Out; stderr: Out | "stdout"; timeout: number }): Promise<number> {
  const p = popen(cmd, opts);
  const rc = await waitFor(p, opts.timeout);
  if (rc === "timeout") {
    p.kill();
    await p.done.catch(() => {});
    throw new PyError(`Command '${pyRepr(cmd)}' timed out after ${opts.timeout} seconds`);
  }
  return rc;
}
