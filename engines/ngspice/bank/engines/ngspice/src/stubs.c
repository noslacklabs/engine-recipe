/*
 * E12: ngspice links shell, file and signal code that a batch run on stdin never needs. Emscripten would
 * import these from JavaScript; defining them here keeps the module to WASI preview1 imports only (what the E4
 * runner admits). Every call fails with ENOSYS; system() fails; there are no signals to deliver.
 */
#include <errno.h>
#include <stddef.h>
#include <sys/types.h>
#include <sys/stat.h>

#define NOSYS { return -ENOSYS; }
int system(const char *a) { (void) a; return -1; }
void emscripten_notify_memory_growth(size_t a) { (void) a; }
void __call_sighandler(void (*fp)(int), int sig) { (void) fp; (void) sig; }
int __syscall_faccessat(int a, const char *b, int c, int d) NOSYS
int __syscall_chdir(const char *a) NOSYS
int __syscall_dup3(int a, int b, int c) NOSYS
int __syscall_getcwd(char *a, size_t b) NOSYS
uid_t __syscall_getuid32(void) { return 0; }
int __syscall_pipe(int a[2]) NOSYS
int __syscall_readlink(const char *a, char *b, size_t c) NOSYS
int __syscall_unlink(const char *a) NOSYS
int __syscall_rmdir(const char *a) NOSYS
int __syscall_stat64(const char *a, struct stat *b) NOSYS

/* ngspice copies its stdin deck into tmpfile() before reading it back (main.c). There are no files, so tmpfile() is a
 * growable memory stream (fopencookie). 4 MiB caps it; a bundle's cases are far smaller. */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define DECK_BYTES (4 * 1024 * 1024)
struct mem { char *buf; size_t len, cap, pos; };
static ssize_t mem_read(void *c, char *out, size_t n) {
    struct mem *m = c;
    size_t take = m->pos < m->len ? m->len - m->pos : 0;
    if (take > n) take = n;
    memcpy(out, m->buf + m->pos, take);
    m->pos += take;
    return (ssize_t) take;
}
static ssize_t mem_write(void *c, const char *in, size_t n) {
    struct mem *m = c;
    if (n > DECK_BYTES - m->pos) { errno = EFBIG; return -1; }
    if (m->pos + n > m->cap) {
        size_t cap = m->cap ? m->cap : 4096;
        while (cap < m->pos + n) cap *= 2;
        char *b = realloc(m->buf, cap);
        if (!b) { errno = ENOMEM; return -1; }
        m->buf = b; m->cap = cap;
    }
    memcpy(m->buf + m->pos, in, n);
    m->pos += n;
    if (m->pos > m->len) m->len = m->pos;
    return (ssize_t) n;
}
static int mem_seek(void *c, off_t *off, int whence) {
    struct mem *m = c;
    off_t base = whence == SEEK_SET ? 0 : whence == SEEK_CUR ? (off_t) m->pos : (off_t) m->len;
    off_t to = base + *off;
    if (to < 0 || to > DECK_BYTES) { errno = EINVAL; return -1; }
    m->pos = (size_t) to;
    *off = to;
    return 0;
}
static int mem_close(void *c) { struct mem *m = c; free(m->buf); free(m); return 0; }
FILE *tmpfile(void) {
    struct mem *m = calloc(1, sizeof *m);
    if (!m) return NULL;
    cookie_io_functions_t io = { mem_read, mem_write, mem_seek, mem_close };
    FILE *f = fopencookie(m, "w+", io);
    if (!f) free(m);
    return f;
}

/* The E4 runner reports stdin as a character device, so ngspice took it for a terminal and never read the deck.
 * Nothing here is a terminal. */
int isatty(int fd) { (void) fd; errno = ENOTTY; return 0; }
