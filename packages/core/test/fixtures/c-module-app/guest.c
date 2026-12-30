/* Calls every function of the fixture's library the way a compiled app does. */
#include "ios/Bridge/tally.h"
#include <stdlib.h>
#include <string.h>

static char heard[256];
static Tally *tally;
static int32_t judged[4];

static void hear(void *context, const char *said) {
  strcat(heard, context == heard ? "[" : "<");
  strcat(heard, said);
  strcat(heard, "]");
}

static int32_t judge(void *context, const TallySeen *seen) {
  int32_t *out = context;
  out[0] = (int32_t)seen->count;
  out[1] = seen->numbers[seen->count - 1];
  out[2] = seen->is_even;
  out[3] = (int32_t)strlen(seen->label);
  /* The library's main thread is waiting for this callback, and has to answer the call in it. */
  int32_t extra = 1;
  tally_add(tally, &extra, 1);
  return (int32_t)(seen->mean / -10);
}

const char *guest_heard(void) { return heard; }
const int32_t *guest_judged(void) { return judged; }

int64_t guest_start(void) {
  tally = tally_start("caf\xc3\xa9", hear, NULL);
  const int32_t numbers[] = { 2147483647, 3, -7, 2 };
  return tally_add(tally, numbers, 4);
}

int32_t guest_describe(void) {
  heard[0] = 0;
  tally_describe(tally, hear, heard);
  return (int32_t)strlen(heard);
}

void guest_describe_later(void) {
  heard[0] = 0;
  tally_describe_later(tally);
}

int32_t guest_judge(void) { return tally_judge(tally, judge, judged); }

int32_t guest_range(void) {
  int32_t low = 0, high = 0;
  return tally_range(tally, &low, &high) && low == -7 && high == 2147483647;
}

float guest_scale(void) {
  float samples[] = { 1.5f, -2.0f };
  tally_scale(samples, 2, 2.0f);
  return samples[0] * 100 + samples[1];
}

int32_t guest_name(void) {
  heard[0] = 0;
  char *name = tally_copy_name(tally);
  strcpy(heard, name);
  tally_free_name(name);
  return (int32_t)strlen(heard);
}

void guest_free_foreign_name(void) { tally_free_name(heard); }
