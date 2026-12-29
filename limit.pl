#!/usr/bin/perl
# Stands in for the shell of one OpenCode command. Starts the real shell inside a
# cgroup that belongs to the thread, waits for it, and ends the way it ended. It
# stays outside that cgroup, so it survives to say why a command was killed.
use strict;
use warnings;

my $SHARED = "/sys/fs/cgroup/user.slice/user-$<.slice/user\@$<.service/agent.slice/agent-shells.slice";
my $UNIT   = "$SHARED/agent-threads.service";

my $shell   = delete $ENV{THREAD_LIMITS_SHELL}  or die "thread-limits: THREAD_LIMITS_SHELL is not set\n";
my $memory  = delete $ENV{THREAD_LIMITS_MEMORY} or die "thread-limits: THREAD_LIMITS_MEMORY is not set\n";
my $session = ($ENV{OPENCODE_SESSION_ID} // "") =~ /^(\w+)$/ ? $1 : "no-session";
my $thread  = "$UNIT/$session";
my $command = "$thread/$$-$^T";
my $log_file = $0 =~ s{[^/]*$}{thread-limits.log}r;
$ENV{THREAD_MEMORY_LIMIT} = "$thread/memory.max";

sub get {
    my ($file) = @_;
    open(my $handle, "<", $file) or return "";
    local $/;
    return <$handle> // "";
}

sub put {
    my ($file, $value) = @_;
    open(my $handle, ">", $file) or die "$file: $!\n";
    syswrite($handle, $value) // die "$file: $!\n";
}

sub count { get($_[0]) =~ /^$_[1] (\d+)/m ? $1 : 0 }

sub report {
    open(my $log, ">>", $log_file) or return;
    my @now = localtime;
    syswrite($log, sprintf("%d-%02d-%02d %02d:%02d:%02d %s %s\n", $now[5] + 1900, $now[4] + 1, @now[3, 2, 1, 0], $session, $_[0] =~ s/\s+$//r));
}

# The daemon that starts commands begins life in its server's cgroup. Keep it, and
# whatever it runs without this script, under the shared limit instead.
sub adopt_daemon {
    my $daemon = getppid;
    return if get("/proc/$daemon/comm") !~ /^opencode-pty/ || get("/proc/$daemon/cgroup") =~ m{/agent-shells\.slice/};
    put("$UNIT/holder/cgroup.procs", $daemon);
}

# Moves this process into the command's cgroup. Another command's sweep can remove
# a cgroup that is still empty, so a failed attempt starts over.
sub enter {
    for my $attempt (1 .. 20) {
        return if eval {
            mkdir $thread;
            put("$thread/cgroup.subtree_control", "+memory");
            put("$thread/memory.max", $memory) if get("$thread/memory.max") =~ /^max/;
            mkdir $command;
            put("$command/memory.oom.group", 1);
            put("$command/cgroup.procs", 0);
            1;
        };
    }
    die $@;
}

# The way in when that fails: a scope of its own, directly under the shared limit.
sub enter_shared {
    system("/usr/bin/busctl", "--user", "--quiet", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
        "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))", "agent-shells-$$.scope", "fail",
        2, "PIDs", "au", 1, $$, "Slice", "s", "agent-shells.slice", 0) == 0;
}

# rmdir fails on a cgroup that still has processes, so this removes only empty ones.
sub sweep {
    rmdir for glob("$UNIT/*/*-*");
    rmdir for grep { !m{/holder$} } glob("$UNIT/*");
}

$ENV{XDG_RUNTIME_DIR} //= "/run/user/$<";
if (!-d "$UNIT/holder") {
    my $error = `/usr/bin/systemctl --user start agent-threads.service 2>&1`;
    report("agent-threads.service did not start: $error") if $?;
}
eval { put("$UNIT/cgroup.subtree_control", "+memory"); adopt_daemon(); 1 } or report("setup failed: $@");
my $limit_hits = count("$thread/memory.events.local", "oom");

my @forwarded = qw(TERM INT HUP QUIT USR1 USR2);
my ($pid, $early);
$SIG{$_} = sub { $early = shift; kill $early, $pid if $pid } for @forwarded;

$pid = fork;
if (!$pid) {
    report("fork failed, so this command has no thread limit: $!") if !defined $pid;
    if (!eval { enter(); 1 }) {
        my $error = $@;
        report((enter_shared() ? "this command has only the shared limit" : "this command has no limit") . ": $error");
    }
    # When the whole login runs out, the kernel should pick a command over a server.
    eval { put("/proc/self/oom_score_adj", 500) };
    $SIG{$_} = "DEFAULT" for @forwarded;
    kill $early, $$ if $early;
    # Two cores stay free for the servers, and the shell dies with this script.
    my ($last_core) = get("/sys/devices/system/cpu/online") =~ /(\d+)\s*$/;
    my @cores = ($last_core // 0) > 2 ? ("/usr/bin/taskset", "-c", "0-" . ($last_core - 2)) : ();
    no warnings "exec";
    exec @cores, "/usr/bin/setpriv", "--pdeathsig", "KILL", $shell, @ARGV;
    exec $shell, @ARGV;
    report("cannot run $shell: $!");
    exit 127;
}
kill $early, $pid if $early;
$0 = "thread-limits"; # so that pgrep -f finds the command once
waitpid($pid, 0);
my $status = $?;

if (count("$command/memory.events", "oom_kill")) {
    my $size   = get("$thread/memory.max") =~ /^(\d+)/       ? sprintf("%.3g GB", $1 / 2**30) : "unlimited";
    my $shared = get("$SHARED/memory.max") =~ /^(\d+)/       ? sprintf("%.3g GB", $1 / 2**30) : "unlimited";
    my $own    = count("$thread/memory.events.local", "oom") > $limit_hits;
    my $why    = $own
        ? "this thread's commands reached their memory limit of $size, counted together. The same command will hit it again. Use fewer workers or a smaller input. If it really needs more, raise the limit until the thread's commands end: echo 12G > \"\$THREAD_MEMORY_LIMIT\" && COMMAND"
        : "the commands of all threads together reached their shared memory limit of $shared. Another thread may be using most of it. Use fewer workers or a smaller input, or try again later.";
    syswrite(STDERR, "\n[thread-limits] The kernel killed this command: $why\n");
    report("killed at the " . ($own ? "thread limit of $size" : "shared limit of $shared") . ": " . substr($ARGV[-1] // "", 0, 200) =~ s/\s+/ /gr);
}
sweep();

$SIG{$_} = "DEFAULT" for @forwarded;
kill $status & 127, $$ if $status & 127;
exit $status >> 8;
