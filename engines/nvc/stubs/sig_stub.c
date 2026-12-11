#include <signal.h>
#include <errno.h>
int sigsuspend(const sigset_t *mask) { (void)mask; errno = EINTR; return -1; }
#include <semaphore.h>
/* Single-threaded build: nobody else can post, so a timed wait just times out. */
int sem_timedwait(sem_t *restrict sem, const struct timespec *restrict t) { (void)t; if (sem_trywait(sem) == 0) return 0; errno = ETIMEDOUT; return -1; }
