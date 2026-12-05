/* Private B1 timing build. The host restores a stopped VM before each request.
 * Only the trusted supervisor sees the mailbox or the serial control fd. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
#include <poll.h>
#include <sched.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#define ROOT "/tmp/e5-root"
#define WORK ROOT "/work"
/* Each request's script lives on a root-only tmpfs, outside the learner's volume, so a later
 * request on the same guest (a fixture setup before the baseline snapshot, an inspection after a
 * case) never depends on what the learner left in /tmp or on free space in its volume. */
#define SCRIPT_DIR ROOT "/run"
#define SCRIPT SCRIPT_DIR "/solution.sh"
#define CG "/sys/fs/cgroup/e5"
#define OBS_COUNT 16u
#define OBS_PATH 240u
#define OBS_BYTES (256u << 10)
#define OBS_FIELDS 5u
static unsigned char observations[OBS_BYTES + OBS_COUNT * OBS_FIELDS * 4];
static char paths[OBS_COUNT][OBS_PATH+1];
static size_t obs_size;
#define FRAME (2u << 20)
#define STREAM (64u << 10)
static unsigned char frame[FRAME], streams[2][STREAM];
static size_t cursor, size, captured[2];
/* Errors. The supervisor is the guest's init, so it must never exit once it serves requests: a
 * malformed request, or a request that fails before its case runs, answers with an error response
 * (kind 2) and the host restores the guest before using it again. The learner process, before it
 * becomes Bash, reports a setup failure on a private close-on-exec channel (kind 3), so a setup
 * failure can never look like the learner's own exit status. The reaper only exits: the supervisor
 * sees its status. Before the first request (boot), a failure still ends init. */
enum { SUPERVISOR, REAPER, LEARNER };
static int role = SUPERVISOR, serving, setup_fd = -1;
static jmp_buf request_env;
static char message[512];
static uint32_t error_kind, current_id = 0xffffffffu;
static void refuse(int err, const char *what) {
    if (err) snprintf(message, sizeof message, "%s: %s", what, strerror(err));
    else snprintf(message, sizeof message, "%s", what);
    if (role == LEARNER) {
        /* Raw writes: put() reports through this function. */
        for (size_t n = strlen(message), done = 0; done < n;) {
            ssize_t w = write(setup_fd, message + done, n - done);
            if (w < 0 && errno == EINTR) continue;
            if (w <= 0) break;
            done += w;
        }
        _exit(125);
    }
    if (role == REAPER) _exit(125);
    if (!serving) { fprintf(stderr, "%s\n", message); _exit(125); }
    error_kind = 2;
    longjmp(request_env, 1);
}
static void fail(const char *what) { refuse(errno, what); }
static void bad(const char *what) { refuse(0, what); }
static void check(int rc, const char *what) { if (rc < 0) fail(what); }
static void mkdir_ok(const char *s) { if (mkdir(s, 0755) && errno != EEXIST) fail(s); }
static void put(int fd, const void *s, size_t n) {
    while (n) {
        ssize_t w = write(fd, s, n);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) fail("write");
        s = (const char *)s + w;
        n -= w;
    }
}
static void setting(const char *path, const char *value) {
    int fd = open(path, O_WRONLY|O_CLOEXEC);
    check(fd, path); put(fd, value, strlen(value)); check(close(fd), path);
}
static void readonly(const char *src, const char *dest) {
    mkdir_ok(dest);
    check(mount(src, dest, NULL, MS_BIND, NULL), dest);
    check(mount(NULL, dest, NULL, MS_REMOUNT|MS_BIND|MS_RDONLY|MS_NOSUID|MS_NODEV, NULL), dest);
}
static void node(const char *path, unsigned major, unsigned minor) {
    check(mknod(path, S_IFCHR|0666, makedev(major, minor)), path);
}
static void setup(void) {
    umask(0);
    setting("/proc/sys/kernel/dmesg_restrict", "1");
    setting("/proc/sys/kernel/kptr_restrict", "2");
    setting("/proc/sys/fs/protected_hardlinks", "1");
    setting("/proc/sys/fs/protected_symlinks", "1");
    check(chmod("/etc/shadow", 0600), "shadow permissions");
    check(unshare(CLONE_NEWNS), "mount namespace");
    check(mount(NULL, "/", NULL, MS_REC|MS_PRIVATE, NULL), "mount propagation");
    mkdir_ok("/sys/fs/cgroup");
    check(mount("cgroup2", "/sys/fs/cgroup", "cgroup2", 0, NULL), "cgroup2");
    setting("/sys/fs/cgroup/cgroup.subtree_control", "+memory +pids");
    mkdir_ok(CG);
    setting(CG "/pids.max", "32");
    setting(CG "/memory.max", "50331648");
    setting(CG "/memory.oom.group", "1");
    mkdir_ok(ROOT);
    check(mount("tmpfs", ROOT, "tmpfs", MS_NOSUID, "size=1m"), ROOT);
    readonly("/usr", ROOT "/usr");
    readonly("/etc", ROOT "/etc");
    check(symlink("usr/bin", ROOT "/bin"), "bin");
    check(symlink("usr/sbin", ROOT "/sbin"), "sbin");
    check(symlink("usr/lib", ROOT "/lib"), "lib");
    mkdir_ok(ROOT "/dev");
    node(ROOT "/dev/null", 1, 3); node(ROOT "/dev/zero", 1, 5);
    node(ROOT "/dev/random", 1, 8); node(ROOT "/dev/urandom", 1, 9);
    check(symlink("/proc/self/fd", ROOT "/dev/fd"), "fd");
    mkdir_ok(ROOT "/proc"); mkdir_ok(WORK); mkdir_ok(ROOT "/tmp"); mkdir_ok(SCRIPT_DIR);
    check(mount("tmpfs", SCRIPT_DIR, "tmpfs", MS_NOSUID|MS_NODEV|MS_NOEXEC, "size=64k,nr_inodes=16,mode=0755"), SCRIPT_DIR);
    check(mount(NULL, ROOT, NULL, MS_REMOUNT|MS_RDONLY|MS_NOSUID, NULL), "root ro");
    mkdir_ok("/tmp/e5-volume");
    check(mount("tmpfs", "/tmp/e5-volume", "tmpfs", MS_NOSUID|MS_NODEV, "size=16m,nr_inodes=4096"), WORK);
    mkdir_ok("/tmp/e5-volume/work"); mkdir_ok("/tmp/e5-volume/tmp");
    check(mount("/tmp/e5-volume/work", WORK, NULL, MS_BIND, NULL), "work");
    check(mount("/tmp/e5-volume/tmp", ROOT "/tmp", NULL, MS_BIND, NULL), "tmp");
    check(chmod(ROOT "/tmp", 01777), "tmp mode");
    check(chown(WORK, 1000, 1000), WORK);
}
static unsigned char *take(size_t n) {
    if (n > size - cursor) bad("short request");
    unsigned char *p = frame + cursor; cursor += n; return p;
}
static uint32_t word(void) { uint32_t n; memcpy(&n, take(4), 4); return n; }
static void component(const char *s) {
    if (!*s || !strcmp(s, ".") || !strcmp(s, "..")) bad("fixture component");
}
static void restore_entry(void) {
    uint32_t kind = word(), mode = word(), path_n = word(), data_n = word();
    if (!path_n || path_n >= PATH_MAX || mode > 0777) bad("fixture metadata");
    char path[PATH_MAX];
    memcpy(path, take(path_n), path_n); path[path_n] = 0;
    if (strlen(path) != path_n) bad("fixture path");
    unsigned char *data = take(data_n);
    int dir = open(WORK, O_DIRECTORY|O_CLOEXEC);
    check(dir, WORK);
    char *leaf = path, *slash;
    while ((slash = strchr(leaf, '/'))) {
        *slash = 0; component(leaf);
        int next = openat(dir, leaf, O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        check(next, leaf); close(dir); dir = next; leaf = slash + 1;
    }
    component(leaf);
    if (kind == 1 && !data_n) {
        check(mkdirat(dir, leaf, mode), leaf);
    } else if (!kind) {
        int fd = openat(dir, leaf, O_CREAT|O_EXCL|O_NOFOLLOW|O_WRONLY|O_CLOEXEC, mode);
        check(fd, leaf); put(fd, data, data_n); check(close(fd), leaf);
    } else if (kind == 2 && data_n && data_n < PATH_MAX && !memchr(data, 0, data_n)) {
        char target[PATH_MAX];
        memcpy(target, data, data_n); target[data_n] = 0;
        check(symlinkat(target, dir, leaf), leaf);
    } else { bad("unsupported fixture type"); }
    check(fchownat(dir, leaf, 1000, 1000, AT_SYMLINK_NOFOLLOW), leaf);
    close(dir);
}
static void read_all(int fd, unsigned char *buf, size_t len) {
    for (size_t i = 0; i < len;) {
        ssize_t n = read(fd, buf+i, len-i);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) fail("read");
        if (!n) bad("read: end of input");
        i += n;
    }
}
static void load(int serial) {
    int fd = 0;
    if (serial) {
        uint32_t length;
        read_all(fd,(unsigned char *)&length,sizeof(length));
        size = length;
    } else {
        fd = open("/mnt/case/request", O_RDONLY|O_CLOEXEC);
        check(fd, "request"); struct stat st;
        check(fstat(fd, &st), "request size");
        size = st.st_size;
    }
    if (size < 4 || size > FRAME) bad("request size");
    cursor = 0;
    if (serial == 2) {
        for (size_t pos=0; pos<size;) {
            size_t n = size-pos < 256 ? size-pos : 256;
            put(1,"+",1);
            read_all(fd,frame+pos,n); pos+=n;
        }
    } else read_all(fd,frame,size);
    if (!serial) close(fd);
    unsigned count = word();
    if (count > 1024) bad("fixture count");
    for (unsigned i=0; i<count; i++) restore_entry();
    if (cursor - 4 > (1u << 20)) bad("fixture bytes");
}
static void limit(int which, rlim_t n) {
    struct rlimit rl = {n,n}; check(setrlimit(which, &rl), "rlimit");
}
struct run_options {
    char args[32][1025], env[16][1025], cwd[1025];
    unsigned argc, envc, mask;
    int input;
};
static void run_string(char dest[1025]) {
    unsigned n = word();
    if (n > 1024) bad("run string size");
    memcpy(dest, take(n), n); dest[n] = 0;
    if (strlen(dest) != n) bad("run string NUL");
}
static void read_options(struct run_options *opt) {
    opt->argc = word();
    if (opt->argc > 32) bad("argument count");
    for (unsigned i=0; i<opt->argc; i++) run_string(opt->args[i]);
    opt->envc = word();
    if (opt->envc > 16) bad("environment count");
    for (unsigned i=0; i<opt->envc; i++) {
        run_string(opt->env[i]);
        char *key = opt->env[i], *eq = strchr(key, '=');
        if (!eq || (strncmp(key,"DEPLOY_ENV=",11) &&
            (strncmp(key,"CASE_",5) || eq <= key+5 ||
             key+strspn(key,"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_") != eq))) bad("environment name");
    }
    run_string(opt->cwd);
    opt->mask = word();
    unsigned n = word();
    if (opt->mask > 0777 || n > 65536) bad("run bounds");
    const unsigned char *input = take(n); /* before the file exists, so a short request leaves none (t40 G2) */
    int writer = open("/tmp/.e5-stdin", O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
    check(writer,"stdin file");
    put(writer,input,n); check(close(writer),"close stdin writer");
    opt->input = open("/tmp/.e5-stdin", O_RDONLY|O_CLOEXEC);
    check(opt->input,"open stdin");
    check(unlink("/tmp/.e5-stdin"),"unlink stdin");
}
static void child(int p[2][2], int tune, struct run_options *opt) {
    role = LEARNER;
    struct sigaction def = {.sa_handler = SIG_DFL};
    sigemptyset(&def.sa_mask);
    for (int sig = 1; sig < NSIG; sig++) {
        if (sig != SIGKILL && sig != SIGSTOP &&
            sigaction(sig, &def, NULL) < 0 && errno != EINVAL) fail("signal disposition");
    }
    check(sigprocmask(SIG_SETMASK, &def.sa_mask, NULL), "signal mask");
    setting(CG "/cgroup.procs", "0");
    check(setpgid(0,0), "process group");
    check(mount("proc", ROOT "/proc", "proc", MS_RDONLY|MS_NOEXEC|MS_NOSUID|MS_NODEV, NULL), "proc");
    check(chroot(ROOT), "chroot"); check(chdir("/work"), "cwd");
    check(dup2(opt->input, 0), "stdin");
    check(dup2(p[0][1], 1), "stdout"); check(dup2(p[1][1], 2), "stderr");
    /* The setup channel moves to fd 3, still close-on-exec: a successful execve closes it, so
     * Bash and everything it starts can never write to it. */
    if (setup_fd != 3) { check(dup3(setup_fd, 3, O_CLOEXEC), "setup channel"); setup_fd = 3; }
    check(syscall(SYS_close_range, 4, UINT_MAX, 0), "close fds");
    limit(RLIMIT_FSIZE, 4<<20); limit(RLIMIT_NOFILE, 64); limit(RLIMIT_CORE, 0);
    check(setgroups(0,NULL), "groups"); check(setgid(1000), "gid"); check(setuid(1000), "uid");
    check(prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0), "no new privs");
    if (strcmp(opt->cwd, ".")) {
        /* O_PATH: entering a directory needs search permission only, as the spec says, not read. */
        char *next = opt->cwd, *part;
        while ((part = strsep(&next, "/"))) {
            component(part);
            int dir = open(part, O_PATH|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC); check(dir,"run cwd");
            check(fchdir(dir),"enter cwd"); close(dir);
        }
    }
    umask(opt->mask);
    char *env[42] = {"PATH=/usr/bin:/bin","LC_ALL=C","TZ=UTC","HOME=/tmp","HISTFILE=/dev/null",
        "GIT_CONFIG_NOSYSTEM=1","GIT_CONFIG_GLOBAL=/dev/null","GIT_TERMINAL_PROMPT=0",
        "GIT_AUTHOR_NAME=E5","GIT_COMMITTER_NAME=E5","GIT_AUTHOR_EMAIL=e5@example.invalid",
        "GIT_COMMITTER_EMAIL=e5@example.invalid","GIT_AUTHOR_DATE=2001-01-01T00:00:00Z",
        "GIT_COMMITTER_DATE=2001-01-01T00:00:00Z",
        tune ? "GIT_PAGER=cat" : NULL, "GIT_CONFIG_COUNT=3",
        "GIT_CONFIG_KEY_0=gc.auto","GIT_CONFIG_VALUE_0=0",
        "GIT_CONFIG_KEY_1=core.fsmonitor","GIT_CONFIG_VALUE_1=false",
        "GIT_CONFIG_KEY_2=maintenance.auto","GIT_CONFIG_VALUE_2=false", NULL};
    unsigned base = 0;
    while (env[base]) base++;
    for (unsigned i=0; i<opt->envc; i++) env[base+i]=opt->env[i];
    env[base+opt->envc]=NULL;
    char *argv[37] = {"/bin/bash","--noprofile","--norc","/run/solution.sh"};
    for (unsigned i=0; i<opt->argc; i++) argv[4+i]=opt->args[i];
    execve(argv[0], argv, env); fail("exec");
}
/* All learner tasks have exited the PID namespace before collection. Walk only
 * directory descriptors rooted at /work. Never open a device or a FIFO. */
static void collect(char *path, size_t *budget) {
    int dir = open(WORK, O_DIRECTORY|O_CLOEXEC);
    check(dir, WORK);
    char *leaf = path, *slash;
    uint32_t meta[OBS_FIELDS] = {0};
    unsigned char *data = observations + obs_size + sizeof(meta);
    struct stat st;
    while ((slash = strchr(leaf, '/'))) {
        *slash = 0;
        int next = openat(dir, leaf, O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        if (next < 0) {
            if (errno == ENOTDIR || errno == ELOOP) meta[0] = 5;
            else if (errno != ENOENT) fail("observe parent");
            goto done;
        }
        close(dir); dir = next; leaf = slash+1;
    }
    if (fstatat(dir, leaf, &st, AT_SYMLINK_NOFOLLOW)) {
        if (errno != ENOENT) fail("observe metadata");
        goto done;
    }
    meta[1] = st.st_mode & 07777; meta[2] = st.st_uid; meta[3] = st.st_gid;
    meta[0] = S_ISREG(st.st_mode) ? 1 : S_ISDIR(st.st_mode) ? 2 :
        S_ISLNK(st.st_mode) ? 3 : 4;
    if (meta[0] == 1 || meta[0] == 3) {
        if (st.st_size < 0 || (uint64_t)st.st_size > *budget) {
            meta[0] = 6;
            goto done;
        }
        meta[4] = st.st_size;
        if (meta[0] == 1) {
            int file = openat(dir, leaf, O_RDONLY|O_CLOEXEC|O_NONBLOCK|O_NOFOLLOW);
            check(file, "observe file"); read_all(file, data, meta[4]); close(file);
        } else if (readlinkat(dir, leaf, (char *)data, meta[4]) != (ssize_t)meta[4])
            fail("observe symlink");
        *budget -= meta[4];
    }
done:
    close(dir); memcpy(observations + obs_size, meta, sizeof(meta));
    obs_size += sizeof(meta) + meta[4];
}
static unsigned read_paths(void) {
    unsigned n = word();
    if (n > OBS_COUNT) bad("observation count");
    for (unsigned i=0; i<n; i++) {
        unsigned len = word();
        if (!len || len > OBS_PATH) bad("observation path size");
        memcpy(paths[i], take(len), len);
        paths[i][len] = 0;
        char copy[OBS_PATH+1], *next = copy, *part;
        if (strlen(paths[i]) != len) bad("observation NUL");
        strcpy(copy, paths[i]);
        while ((part = strsep(&next, "/"))) component(part);
    }
    return n;
}
static void run(int trace, int serial, int extended) {
    uint32_t argn = word(), tune = word(), len = word();
    current_id = argn;
    unsigned char *script = take(len);
    unsigned count = extended ? read_paths() : 0;
    struct run_options options = {.cwd=".", .mask=0022};
    if (extended) read_options(&options);
    else { options.input=open("/dev/null",O_RDONLY); check(options.input,"stdin"); }
    if (cursor != size) bad("trailing bytes");
    if (unlink(SCRIPT) && errno != ENOENT) fail("stale script");
    int fd = open(SCRIPT, O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC, 0444);
    check(fd, "script"); put(fd, script, len); check(close(fd), "script close");
    int p[2][2]; struct pollfd fds[2];
    for (int i=0;i<2;i++) check(pipe2(p[i],O_CLOEXEC),"pipe");
    if (trace) put(1,"B1:start\n",9);
    int report[2], channel[2];
    check(pipe2(report,O_CLOEXEC), "termination pipe");
    check(pipe2(channel,O_CLOEXEC), "setup channel");
    setup_fd = channel[1];
    /* Each request gets fresh PID and mount namespaces through its reaper. The supervisor never
     * unshares its own PID namespace: Linux allows that once per process, and a guest now serves
     * several requests (fixture setup, the case, an inspection) between restores. */
    pid_t kid = (pid_t)syscall(SYS_clone, CLONE_NEWPID|CLONE_NEWNS|SIGCHLD, 0, 0, 0, 0);
    check(kid,"case namespace");
    if (!kid) {
        /* PID 1 has special signal semantics. Keep it as a trusted reaper,
         * and forward the learner's original wait status before teardown. */
        role = REAPER;
        close(report[0]); close(channel[0]);
        pid_t learner = fork(); check(learner, "learner fork");
        if (!learner) { close(report[1]); child(p, tune, &options); }
        close(channel[1]);
        for (int i=0; i<2; i++) { close(p[i][0]); close(p[i][1]); }
        int learner_status;
        for (;;) {
            pid_t ended = waitpid(-1, &learner_status, 0);
            if (ended == learner) break;
            if (ended < 0 && errno != EINTR) fail("learner wait");
        }
        put(report[1], &learner_status, sizeof(learner_status));
        _exit(0);
    }
    close(report[1]); close(channel[1]); setup_fd = -1;
    close(options.input);
    for (int i=0;i<2;i++) {
        close(p[i][1]); fds[i]=(struct pollfd){.fd=p[i][0],.events=POLLIN}; captured[i]=0;
    }
    int status, exceeded = 0;
    for (int open_count=2; open_count;) {
        if (poll(fds,2,-1)<0) { if (errno==EINTR) continue; fail("poll"); }
        for (int i=0;i<2;i++) if (fds[i].revents) {
            unsigned char chunk[4096]; ssize_t n=read(fds[i].fd,chunk,sizeof(chunk));
            if (n<0) fail("stream");
            if (!n) { close(fds[i].fd); fds[i].fd=-1; open_count--; continue; }
            if ((size_t)n > STREAM-captured[i]) {
                if (!exceeded && kill(kid,SIGKILL) && errno != ESRCH) fail("output limit");
                exceeded=1;
            } else { memcpy(streams[i]+captured[i],chunk,n); captured[i]+=n; }
        }
    }
    check(waitpid(kid,&status,0),"wait");
    /* Every process of the case namespace has exited with its reaper, so the channel has no writer
     * left: it holds the learner's setup failure, or nothing once execve succeeded. */
    ssize_t setup_n;
    do setup_n = read(channel[0], message, sizeof message - 1); while (setup_n < 0 && errno == EINTR);
    if (setup_n < 0) fail("setup channel");
    close(channel[0]);
    if (setup_n) { close(report[0]); message[setup_n] = 0; error_kind = 3; longjmp(request_env, 1); }
    if (!exceeded) {
        if (!WIFEXITED(status) || WEXITSTATUS(status)) bad("case reaper");
        read_all(report[0], (unsigned char *)&status, sizeof(status));
    }
    close(report[0]);
    if (trace) put(1,"B1:end\n",7);
    uint32_t result[] = {exceeded, WIFEXITED(status)?WEXITSTATUS(status):128u+WTERMSIG(status),
        captured[0],captured[1],argn,0,
        WIFSIGNALED(status) ? (WCOREDUMP(status) ? 2u : 1u) : 0u, 0, 0};
    size_t budget = OBS_BYTES;
    obs_size = 0;
    if (!exceeded) for (unsigned i=0; i<count; i++) collect(paths[i], &budget);
    result[5] = obs_size;
    /* What the case left on its volume (work and tmp): bytes and inodes in use. */
    struct statvfs vs;
    check(statvfs("/tmp/e5-volume", &vs), "volume usage");
    result[7] = (uint32_t)((vs.f_blocks - vs.f_bfree) * vs.f_frsize);
    result[8] = (uint32_t)(vs.f_files - vs.f_ffree);
    fd=serial ? 1 : open("/mnt/case/result",O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC,0600);
    check(fd,"result");
    put(fd,result,extended ? sizeof(result) : 16); put(fd,streams[0],captured[0]); put(fd,streams[1],captured[1]);
    if (extended) put(fd,observations,obs_size);
    if (!serial) check(close(fd),"result close");
}
/* The error response for the request that failed. Binary requests (S, O, Q) get a result header
 * whose first word is the error kind (2 request, 3 setup) and whose stdout is the message, with
 * the case ID when the request got that far; the others get one line, "B1:error <message>". */
static void respond_error(char op) {
    serving = 0; /* a failed write here ends init: the serial line itself is broken */
    size_t n = strlen(message);
    if (op=='S' || op=='O' || op=='Q') {
        uint32_t header[9] = {error_kind, 0, (uint32_t)n, 0, current_id, 0, 0, 0, 0};
        put(1, header, op=='S' ? 16 : sizeof header); put(1, message, n);
    } else {
        for (size_t i = 0; i < n; i++) if (message[i]=='\n' || message[i]=='\r') message[i] = ' ';
        put(1, "B1:error ", 9); put(1, message, n); put(1, "\n", 1);
    }
    serving = 1;
}
static char op;
int main(void) {
    setup();
    struct termios t; check(tcgetattr(0,&t),"tty"); cfmakeraw(&t); check(tcsetattr(0,TCSANOW,&t),"raw");
    put(1,"B1:ready\n",9);
    serving = 1;
    for (;;) {
        ssize_t got;
        do got = read(0,&op,1); while (got < 0 && errno == EINTR);
        if (got != 1) { serving = 0; fail("control"); }
        current_id = 0xffffffffu;
        if (setjmp(request_env)) { respond_error(op); continue; }
        if (!strchr("HFRTSOQ", op) || !op) bad("operation");
        load(op=='F' || op=='Q' ? 2 : op=='S' || op=='O');
        if (op=='H' || op=='F') {
            if (cursor != size) bad("trailing bytes");
            put(1,"B1:hydrated\n",12);
        } else if (op=='R' || op=='T' || op=='S' || op=='O' || op=='Q') {
            run(op=='T',op=='S' || op=='O' || op=='Q', op=='O' || op=='Q');
            if (op=='R' || op=='T') put(1,"B1:done\n",8);
        }
        else bad("operation");
    }
}
