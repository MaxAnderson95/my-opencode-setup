# thread-limits

Gives each thread's shell commands their own memory limit on a Linux machine, so one runaway test is killed by itself instead of freezing everything. Does nothing on macOS.

## What an agent sees

A command runs as before: same output, exit status, signals, timeouts and background handling, and the transcript shows the command as typed. All of a thread's commands together get 8 GB. When they go over, the kernel kills the command that hit the limit, and its output ends with the limit and what to do:

```
[thread-limits] The kernel killed this command: this thread's commands reached their memory limit of 8 GB, counted together. [...]
```

A command that needs more raises the limit first. The change lasts until the thread's commands have ended, and the limit shared by all threads still applies:

```bash
echo 12G > "$THREAD_MEMORY_LIMIT" && COMMAND
```

The plugin adds both facts to the shell tool's description, and tells agents not to use `systemd-run`, which starts a command outside these limits. A subagent is its own thread with its own limit, so its runaway cannot kill its parent's or siblings' commands.

## How it works

`thread-limits.ts` replaces the shell in the `create.before` hook with `limit.pl`, saved under the real shell's name in `~/.local/state/opencode/thread-limits/`. OpenCode sets `OPENCODE_SESSION_ID` only after that hook, so the script reads it when the command starts. It then starts the real shell in a cgroup of its own, waits, and ends the same way the shell ended:

```
agent-shells.slice            shared by all threads (20 GB on DevBox)
└── agent-threads.service
    ├── holder                the opencode-pty daemons
    └── ses_...               one thread, 8 GB
        └── PID-TIME          one command, killed as a whole
```

It removes empty cgroups after each command. It also leaves the last two CPU cores to the servers. The cost is about 20 ms per command.

When a thread's cgroup cannot be made, the command still runs, under the shared limit only. Kills and failures are logged to `~/.local/state/opencode/thread-limits/thread-limits.log`.

Not limited per thread: commands an automation runs directly and commands you type with `!` have no thread. The `!` ones share one 8 GB limit, and automation commands have only the shared limit. Terminals opened in the app run in the server's own cgroup.

## Requirements

Linux with systemd and cgroup v2, `perl`, and two user units: `agent-shells.slice` with the shared limit, and `agent-threads.service` with `Delegate=yes`. Mine are in my private dotfiles.
