import { Plugin } from "@opencode/plugin"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

const LIMIT_GB = 8
const NOTE = `Each thread's commands share ${LIMIT_GB} GB of memory, and the kernel kills a command that goes over. Use fewer workers for heavy builds and tests. When a command really needs more, start it with \`echo 12G > "$THREAD_MEMORY_LIMIT" && \`, which lasts until the thread's commands end. Don't wrap commands in \`systemd-run\`; it takes them out of this limit.`

export default Plugin.define({
  id: "thread-limits",
  async setup(ctx) {
    const uid = process.getuid?.()
    if (process.platform !== "linux" || !existsSync(`/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`)) return

    const script = readFileSync(path.join(import.meta.dirname, "limit.pl"), "utf8")
    const directory = path.join(process.env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "opencode/thread-limits")
    mkdirSync(directory, { recursive: true, mode: 0o700 })

    // OpenCode picks a shell's arguments, and reads its syntax, by the file name. So
    // the script is saved once under each shell's name. The rename keeps a server
    // that is starting a command from finding half a file.
    const standIn = (shell: string) => {
      const file = path.join(directory, path.basename(shell))
      if (!existsSync(file) || readFileSync(file, "utf8") !== script) {
        writeFileSync(`${file}.${process.pid}`, script, { mode: 0o700 })
        renameSync(`${file}.${process.pid}`, file)
      }
      return file
    }

    await ctx.shell.hook("create.before", (event) => {
      // Only a command that runs on this machine gets this server's environment.
      if (event.env.PATH === undefined) return
      try {
        const shell = event.shell
        event.shell = standIn(shell)
        event.env.THREAD_LIMITS_SHELL = shell
        event.env.THREAD_LIMITS_MEMORY = `${LIMIT_GB}G`
      } catch (error) {
        console.error("thread-limits: this command has no thread limit", error)
      }
    })

    // Every kind of request that carries the tools, so they keep sharing one prompt cache.
    for (const kind of ["context", "compaction", "generate"] as const) {
      await ctx.session.hook(kind, (event) => {
        if (event.tools.shell) event.tools.shell.description += ` ${NOTE}`
      })
    }
  },
})
