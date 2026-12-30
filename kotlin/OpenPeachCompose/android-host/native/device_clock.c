// Gives an app's process the wall clock of the device it runs on. Inserted with DYLD_INSERT_LIBRARIES, it moves what every
// library of the process reads, the app's own included, by the nanoseconds in the file OPENPEACH_CLOCK names. The host
// writes them there as it starts the app. Monotonic clocks stay as they are.
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define SECOND 1000000000LL

static const volatile int64_t *offset;

__attribute__((constructor)) static void find_offset(void) {
  const char *name = getenv("OPENPEACH_CLOCK");
  int file = name ? open(name, O_RDONLY) : -1;
  if (file < 0) return;
  void *at = mmap(NULL, sizeof *offset, PROT_READ, MAP_SHARED, file, 0);
  close(file);
  if (at != MAP_FAILED) offset = at;
}

static int64_t moved_by(void) { return offset ? *offset : 0; }

// The others ask gettimeofday inside the C library, where it is replaced too, so all of them start from it here.
static int64_t now(void) {
  struct timeval at;
  gettimeofday(&at, NULL);
  return at.tv_sec * SECOND + at.tv_usec * 1000LL + moved_by();
}

static int device_gettimeofday(struct timeval *at, void *zone) {
  int failed = gettimeofday(at, zone);
  if (failed || !at) return failed;
  int64_t moved = now();
  at->tv_sec = moved / SECOND;
  at->tv_usec = (moved % SECOND) / 1000;
  return 0;
}

static int device_clock_gettime(clockid_t clock, struct timespec *at) {
  if (clock != CLOCK_REALTIME) return clock_gettime(clock, at);
  int64_t moved = now();
  at->tv_sec = moved / SECOND;
  at->tv_nsec = moved % SECOND;
  return 0;
}

static uint64_t device_clock_gettime_nsec_np(clockid_t clock) {
  return clock == CLOCK_REALTIME ? (uint64_t)now() : clock_gettime_nsec_np(clock);
}

static time_t device_time(time_t *at) {
  time_t moved = now() / SECOND;
  if (at) *at = moved;
  return moved;
}

// The kernel waits by the computer's clock.
static int device_cond_timedwait(pthread_cond_t *cond, pthread_mutex_t *mutex, const struct timespec *until) {
  int64_t real = until->tv_sec * SECOND + until->tv_nsec - moved_by();
  struct timespec at = {.tv_sec = real / SECOND, .tv_nsec = real % SECOND};
  return pthread_cond_timedwait(cond, mutex, &at);
}

// dyld's interposing table (mach-o/dyld-interposing.h).
#define REPLACES(ours, theirs) \
  __attribute__((used, section("__DATA,__interpose"))) static const void *replaces_##theirs[2] = {(const void *)ours, (const void *)theirs}

REPLACES(device_gettimeofday, gettimeofday);
REPLACES(device_clock_gettime, clock_gettime);
REPLACES(device_clock_gettime_nsec_np, clock_gettime_nsec_np);
REPLACES(device_time, time);
REPLACES(device_cond_timedwait, pthread_cond_timedwait);
