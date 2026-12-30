#ifdef __wasi__
#include <stdbool.h>
#include <stdint.h>

typedef const void *CFTypeRef;
typedef unsigned char Boolean;

// The start of _CFSwiftBridge in CoreFoundation/ForSwiftFoundationOnly.h, whose path a C target is not given.
extern struct {
    struct {
        unsigned long (*typeID)(CFTypeRef object);
        unsigned long (*hash)(CFTypeRef object);
        bool (*isEqual)(CFTypeRef object, CFTypeRef other);
    } NSObject;
} __CFSwiftBridge;

// CoreFoundation reads the type of an object from bits 8 to 17 of its first field, and 0 is no type. A Swift object that
// isn't one of Foundation's own has any field there: the box of a UIColor in a dictionary has the color's address. When
// the bits of two such objects are 0, CFEqual calls the function of the type 0, which traps. Those that it knows for
// Swift objects go to isEqual (CFTYPE_SWIFT_FUNCDISPATCH1 in CFRuntime.c), and so do these: a CF object has a type.
// swiftwasm-shrink.ts links this in the place of CFEqual (--wrap).
Boolean __real_CFEqual(CFTypeRef one, CFTypeRef other);

static bool hasNoType(CFTypeRef object) {
    return (((const uint32_t *)object)[2] >> 8 & 0x3ff) == 0;
}

Boolean __wrap_CFEqual(CFTypeRef one, CFTypeRef other) {
    if (one != other && one && other && hasNoType(one) && hasNoType(other)) {
        return __CFSwiftBridge.NSObject.isEqual(one, other);
    }
    return __real_CFEqual(one, other);
}
#endif
