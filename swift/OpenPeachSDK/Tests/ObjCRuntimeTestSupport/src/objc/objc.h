#ifndef OPENPEACH_OBJC_OBJC_H
#define OPENPEACH_OBJC_OBJC_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct objc_class *Class;
typedef struct objc_object *id;
typedef struct objc_selector *SEL;
typedef id (*IMP)(id, SEL, ...);

#if !defined(OBJC_HIDE_64) && defined(__LP64__)
typedef bool BOOL;
#else
typedef signed char BOOL;
#endif

#ifndef YES
#define YES ((BOOL)1)
#endif

#ifndef NO
#define NO ((BOOL)0)
#endif

#ifndef Nil
#define Nil ((Class)0)
#endif

#ifndef nil
#define nil ((id)0)
#endif

struct objc_object {
    Class isa;
};

struct objc_selector {
    const char *name;
    const char *types;
};

struct objc_super {
    id receiver;
    Class super_class;
};

/* GNUstep 1.9 dispatch slot returned by objc_msg_lookup_sender and objc_slot_lookup_super. */
struct objc_slot {
    Class owner;
    Class cachedFor;
    const char *types;
    int version;
    IMP method;
};

typedef intptr_t NSInteger;
typedef uintptr_t NSUInteger;

const char *sel_getName(SEL sel);
SEL sel_registerName(const char *str);
SEL sel_registerTypedName_np(const char *str, const char *types);
SEL sel_getUid(const char *str);
BOOL sel_isEqual(SEL lhs, SEL rhs);

const char *object_getClassName(id obj);
Class object_getClass(id obj);
Class object_setClass(id obj, Class cls);
BOOL object_isClass(id obj);

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_OBJC_OBJC_H */
