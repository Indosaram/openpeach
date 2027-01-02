#ifndef OPENPEACH_OBJC_FACADE_H
#define OPENPEACH_OBJC_FACADE_H

#include <objc/message.h>
#include <objc/objc.h>
#include <objc/runtime.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Registers a Swift-backed Objective-C peer class (e.g., UIView, UIControl)
 * with an embedded `_swift` opaque peer pointer ivar.
 *
 * If `super_name` is NULL or empty, registers a root ObjC class (or inherits from
 * NSObject if already registered). Returns the registered Class.
 */
Class op_objc_register_swift_class(const char *name, const char *super_name, size_t extra_bytes);

/**
 * Adds or replaces an instance or class method on `cls` by C selector name.
 */
bool op_objc_add_method(Class cls, const char *sel_name, const char *types, IMP imp, bool is_class_method);

/**
 * Resolves the superclass IMP for `[super <sel>]` dispatch from a Swift-backed
 * or ObjC subclass, returning NULL when `receiver == nil` or no super IMP exists.
 */
IMP op_objc_dispatch_super(id receiver, Class current_cls, SEL sel);

/**
 * Reads/writes the `_swift` opaque peer pointer stored on a Swift-backed ObjC peer object.
 */
void op_objc_set_swift_peer(id obj, void *swift_ptr);
void *op_objc_get_swift_peer(id obj);

/**
 * Returns the UTF-8 C string backing an `NSConstantString` literal (`@"..."`),
 * or NULL if `obj` is nil or not an `NSConstantString`.
 */
const char *op_objc_constant_string_utf8(id obj, size_t *out_len);

/**
 * Key-Value Observing (KVO) callback signature.
 */
typedef void (*op_objc_kvo_callback_t)(
    id observer,
    id object,
    const char *keypath,
    id old_value,
    id new_value,
    void *context
);

/**
 * Registers `observer` to receive notifications when `keypath` changes on `object`.
 */
bool op_objc_add_observer(
    id object,
    id observer,
    const char *keypath,
    op_objc_kvo_callback_t callback,
    void *context
);

/**
 * Removes KVO observer registrations matching `(object, observer, keypath)`.
 * When `keypath` is NULL, removes all registrations for `(object, observer)`.
 */
bool op_objc_remove_observer(
    id object,
    id observer,
    const char *keypath
);

/**
 * Dispatches KVO change notifications for `(object, keypath)` to all registered observers.
 */
void op_objc_notify_keypath(
    id object,
    const char *keypath,
    id old_value,
    id new_value
);

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_OBJC_FACADE_H */
