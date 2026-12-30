#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct Tally Tally;
typedef void (*TallyHear)(void *context, const char *said);

typedef struct {
    int64_t total;
    const int32_t *numbers;
    size_t count;
    bool is_even;
    double mean;
    const char *label;
} TallySeen;

typedef int32_t (*TallyJudge)(void *context, const TallySeen *seen);

Tally *tally_start(const char *home, TallyHear hear, void *context);
void tally_free(Tally *tally);
int64_t tally_add(const Tally *tally, const int32_t *numbers, size_t count);
void tally_describe(const Tally *tally, TallyHear hear, void *context);
void tally_describe_later(const Tally *tally);
int32_t tally_judge(const Tally *tally, TallyJudge judge, void *context);
bool tally_range(const Tally *tally, int32_t low[1], int32_t high[1]);
void tally_scale(float *samples, size_t count, float by);
char *tally_copy_name(const Tally *tally);
void tally_free_name(char *name);
// OpenPeach refuses this one: nothing says how many bytes it writes.
void tally_print(const Tally *tally, uint8_t *text);
