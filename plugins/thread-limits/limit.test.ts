import { describe, expect, test } from "bun:test"
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

// Runs real commands through limit.pl, so it needs DevBox's systemd units.
const uid = process.getuid?.()
const shared = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/agent.slice/agent-shells.slice`

function run(command: string, session: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "thread-limits-"))
  copyFileSync(path.join(import.meta.dirname, "limit.pl"), path.join(directory, "bash"))
  const result = Bun.spawnSync([path.join(directory, "bash"), "-c", command], {
    env: { ...process.env, OPENCODE_SESSION_ID: session, THREAD_LIMITS_SHELL: "/bin/bash", THREAD_LIMITS_MEMORY: "256M" },
  })
  rmSync(directory, { recursive: true })
  return { exit: result.exitCode, signal: result.signalCode, out: result.stdout.toString(), err: result.stderr.toString() }
}

describe.skipIf(!existsSync(shared))("limit.pl", () => {
  test("passes output, exit status and signals through", () => {
    expect(run("echo \"a  'b'\"; echo c >&2; exit 7", "ses_test1")).toEqual({ exit: 7, signal: undefined, out: "a  'b'\n", err: "c\n" })
    expect(run("kill -TERM $$", "ses_test1").signal).toBe("SIGTERM")
  })

  test("limits the command inside its thread's cgroup and cleans up", () => {
    const { out } = run("cat /proc/self/cgroup $THREAD_MEMORY_LIMIT", "ses_test2")
    expect(out).toContain("/agent-threads.service/ses_test2/")
    expect(out).toContain(`\n${256 * 2 ** 20}\n`)
    expect(existsSync(`${shared}/agent-threads.service/ses_test2`)).toBe(false)
  })

  test("says why a command was killed, and lets it ask for more", () => {
    const use400MB = "head -c 400000000 /dev/zero | tail -c 400000000 | wc -c"
    const killed = run(use400MB, "ses_test3")
    expect(killed.signal).toBe("SIGKILL")
    expect(killed.err).toContain("this thread's commands reached their memory limit of 0.25 GB")
    expect(run(`echo 1G > "$THREAD_MEMORY_LIMIT" && ${use400MB}`, "ses_test3").out).toBe("400000000\n")
  })
})
