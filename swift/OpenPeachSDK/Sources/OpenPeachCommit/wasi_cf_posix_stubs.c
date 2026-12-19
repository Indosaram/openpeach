#ifdef __wasi__
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

// Minimal POSIX network interface stubs for wasm32-unknown-wasip1.
int getifaddrs(void **ifap) {
    if (ifap) {
        *ifap = NULL;
    }
    return -1;
}

void freeifaddrs(void *ifa) {
    (void)ifa;
}

// Minimal CoreFoundation RunLoopTimer stubs required when Foundation.Timer is linked on WASI.
typedef struct _OPCFRunLoopTimer {
    double fireDate;
    double interval;
    double tolerance;
    uint8_t valid;
} _OPCFRunLoopTimer;

static int _op_default_mode_sentinel = 0;
const void *kCFRunLoopDefaultMode = &_op_default_mode_sentinel;

static int _op_current_runloop_sentinel = 0;
void *CFRunLoopGetCurrent(void) {
    return &_op_current_runloop_sentinel;
}

void CFRunLoopAddTimer(void *rl, void *timer, const void *mode) {
    (void)rl;
    (void)timer;
    (void)mode;
}

void *CFRunLoopTimerCreate(
    void *allocator,
    double fireDate,
    double interval,
    unsigned long flags,
    long order,
    void *callout,
    void *context
) {
    (void)allocator;
    (void)flags;
    (void)order;
    (void)callout;
    (void)context;
    _OPCFRunLoopTimer *t = (_OPCFRunLoopTimer *)malloc(sizeof(_OPCFRunLoopTimer));
    if (!t) return NULL;
    t->fireDate = fireDate;
    t->interval = interval;
    t->tolerance = 0.0;
    t->valid = 1;
    return t;
}

double CFRunLoopTimerGetNextFireDate(void *timer) {
    return timer ? ((_OPCFRunLoopTimer *)timer)->fireDate : 0.0;
}

void CFRunLoopTimerSetNextFireDate(void *timer, double fireDate) {
    if (timer) ((_OPCFRunLoopTimer *)timer)->fireDate = fireDate;
}

double CFRunLoopTimerGetInterval(void *timer) {
    return timer ? ((_OPCFRunLoopTimer *)timer)->interval : 0.0;
}

double CFRunLoopTimerGetTolerance(void *timer) {
    return timer ? ((_OPCFRunLoopTimer *)timer)->tolerance : 0.0;
}

void CFRunLoopTimerSetTolerance(void *timer, double tolerance) {
    if (timer) ((_OPCFRunLoopTimer *)timer)->tolerance = tolerance;
}

void CFRunLoopTimerInvalidate(void *timer) {
    if (timer) ((_OPCFRunLoopTimer *)timer)->valid = 0;
}

uint8_t CFRunLoopTimerIsValid(void *timer) {
    return timer ? ((_OPCFRunLoopTimer *)timer)->valid : 0;
}
#endif
