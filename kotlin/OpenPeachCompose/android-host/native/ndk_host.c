/* Host versions of the NDK's liblog entry points; what an app logs goes to the worker's stderr. */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>

int __android_log_write(int priority, const char *tag, const char *text) {
    return fprintf(stderr, "%d/%s: %s\n", priority, tag ? tag : "", text ? text : "");
}

int __android_log_buf_write(int buffer, int priority, const char *tag, const char *text) {
    (void)buffer;
    return __android_log_write(priority, tag, text);
}

int __android_log_vprint(int priority, const char *tag, const char *format, va_list values) {
    int count = fprintf(stderr, "%d/%s: ", priority, tag ? tag : "");
    count += vfprintf(stderr, format, values);
    fputc('\n', stderr);
    return count + 1;
}

int __android_log_print(int priority, const char *tag, const char *format, ...) {
    va_list values;
    va_start(values, format);
    int count = __android_log_vprint(priority, tag, format, values);
    va_end(values);
    return count;
}

int __android_log_is_loggable(int priority, const char *tag, int fallback) {
    (void)tag;
    return priority >= fallback;
}

void __android_log_assert(const char *condition, const char *tag, const char *format, ...) {
    if (format) {
        va_list values;
        va_start(values, format);
        __android_log_vprint(7, tag, format, values);
        va_end(values);
    } else {
        __android_log_print(7, tag, "Assertion failed: %s", condition ? condition : "");
    }
    abort();
}
