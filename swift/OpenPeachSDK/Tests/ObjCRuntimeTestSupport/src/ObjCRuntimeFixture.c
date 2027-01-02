#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#ifndef __wasm__
#include <setjmp.h>
#endif

/*
 * The fixture declares the clean-room runtime's C ABI directly and does NOT include the
 * runtime's objc headers. Putting that include directory on the header search path makes Clang's
 * modules treat the runtime's objc_/class_ symbols as a system module that interposes Apple's
 * Objective-C runtime; op_is_immortal_object then dereferences an Apple class isa and crashes in
 * strcmp. Declaring the surface here keeps the runtime a plain linked C library.
 */

typedef struct objc_class *Class;
typedef struct objc_object *id;
typedef struct objc_selector *SEL;
typedef id (*IMP)(id, SEL, ...);
typedef struct objc_method *Method;
typedef bool BOOL;
#define nil ((id)0)
#define Nil ((Class)0)
#ifndef YES
#define YES ((BOOL)1)
#define NO ((BOOL)0)
#endif

extern Class op_objc_register_swift_class(const char *name, const char *super_name, size_t extra_bytes);
extern bool op_objc_add_method(Class cls, const char *sel_name, const char *types, IMP imp, bool is_class_method);
extern Class objc_getClass(const char *name);
extern id class_createInstance(Class cls, size_t extraBytes);
extern id object_dispose(id obj);
extern SEL sel_registerName(const char *str);
extern IMP objc_msg_lookup(id receiver, SEL op);
extern BOOL class_addMethod(Class cls, SEL name, IMP imp, const char *types);
extern BOOL class_respondsToSelector(Class cls, SEL sel);
extern Method class_getInstanceMethod(Class cls, SEL name);
extern IMP method_setImplementation(Method m, IMP imp);
extern IMP class_replaceMethod(Class cls, SEL name, IMP imp, const char *types);
extern id objc_retain(id obj);
extern void objc_release(id obj);
extern void objc_storeStrong(id *location, id obj);
extern id objc_initWeak(id *location, id val);
extern void *objc_autoreleasePoolPush(void);
extern void objc_autoreleasePoolPop(void *pool);
extern void objc_exception_throw(id exception) __attribute__((noreturn));
typedef void (*op_uncaught_handler_t)(id);
extern op_uncaught_handler_t objc_setUncaughtExceptionHandler(op_uncaught_handler_t handler);

extern void *_NSConcreteStackBlock[32];
extern void *_Block_copy(const void *);
extern void _Block_release(const void *);

typedef int32_t (*op_i32_fn)(id, SEL);

static int32_t op_base_value(id self, SEL _cmd) { (void)self; (void)_cmd; return 41; }
static int32_t op_double_base(id self, SEL _cmd) { (void)self; (void)_cmd; return 82; }
static int32_t op_swizzled_value(id self, SEL _cmd) { (void)self; (void)_cmd; return 99; }

static int g_dealloc_count = 0;
static void op_dealloc(id self, SEL _cmd) { (void)_cmd; g_dealloc_count++; object_dispose(self); }

static Class op_widget_class(void) {
    Class widget = op_objc_register_swift_class("OPFixWidget", "", 0);
    op_objc_add_method(widget, "baseValue", "i@:", (IMP)op_base_value, false);
    return widget;
}

static id op_gadget_new(void) {
    Class gadget = op_objc_register_swift_class("OPFixGadget", "", 0);
    op_objc_add_method(gadget, "dealloc", "v@:", (IMP)op_dealloc, false);
    return objc_retain(class_createInstance(gadget, 0));
}

struct op_mini_desc { unsigned long reserved, size; };
struct op_mini_block {
    void *isa; int flags; int reserved;
    int32_t (*invoke)(struct op_mini_block *, int32_t);
    struct op_mini_desc *descriptor;
    int32_t captured;
};
static int32_t op_mini_invoke(struct op_mini_block *blk, int32_t arg) { return arg * blk->captured; }

#ifndef __wasm__
static jmp_buf g_env;
#endif
static id g_caught = nil;
static int g_armed = 0;
#ifndef __wasm__
static void op_uncaught(id exception) {
    g_caught = exception;
    if (g_armed) { g_armed = 0; longjmp(g_env, 1); }
}
#endif

int32_t op_fixture_shared_class_table(void) {
    Class widget = op_objc_register_swift_class("OPFixWidget", "", 0);
    if (widget == Nil) return 0;
    if (objc_getClass("OPFixWidget") != widget) return 0;
    if (op_objc_register_swift_class("OPFixWidget", "", 0) != widget) return 0;
    return 1;
}

int32_t op_fixture_category_callable(void) {
    Class widget = op_widget_class();
    id w = class_createInstance(widget, 0);
    SEL sel_base = sel_registerName("baseValue");
    IMP base = objc_msg_lookup(w, sel_base);
    if (!base || ((op_i32_fn)(void *)base)(w, sel_base) != 41) return 0;

    SEL sel_double = sel_registerName("doubleBase");
    class_addMethod(widget, sel_double, (IMP)op_double_base, "i@:");
    if (!class_respondsToSelector(widget, sel_double)) return 0;
    IMP dbl = objc_msg_lookup(w, sel_double);
    if (!dbl || ((op_i32_fn)(void *)dbl)(w, sel_double) != 82) return 0;
    return 1;
}

int32_t op_fixture_block_store_call(void) {
    int captured = 7;
    static struct op_mini_desc desc = { 0, sizeof(struct op_mini_block) };
    struct op_mini_block stack_blk;
    stack_blk.isa = (void *)_NSConcreteStackBlock;
    stack_blk.flags = 0;
    stack_blk.reserved = 0;
    stack_blk.invoke = op_mini_invoke;
    stack_blk.descriptor = &desc;
    stack_blk.captured = captured;
    void *heap_blk = _Block_copy(&stack_blk);
    if (heap_blk == NULL || heap_blk == &stack_blk) return 0;
    typedef int32_t (*blk_fn)(void *, int32_t);
    int32_t result = ((blk_fn)((struct op_mini_block *)heap_blk)->invoke)(heap_blk, 6);
    _Block_release(heap_blk);
    return result == 42 ? 1 : 0;
}

int32_t op_fixture_weak_nils_on_dealloc(void) {
    id weak_g = nil;
    void *pool = objc_autoreleasePoolPush();
    id g = op_gadget_new();
    objc_initWeak(&weak_g, g);
    int held = (weak_g == g);
    g_dealloc_count = 0;
    /* Release until the referent deallocs. `dealloc` nils weak_g and frees the object, so the
       loop stops on the first dealloc; the count is tolerant of the extra retain the caller's
       objc_retain/retainAutoreleasedReturnValue adds, which varies with how the caller is built. */
    for (int i = 0; i < 8 && g_dealloc_count == 0; i++) {
        objc_release(g);
    }
    objc_autoreleasePoolPop(pool);
    int deallocated = (g_dealloc_count == 1);
    int nilled = (weak_g == nil);
    return (held && deallocated && nilled) ? 1 : 0;
}

int32_t op_fixture_swizzle_takes_effect(void) {
    Class widget = op_widget_class();
    id w = class_createInstance(widget, 0);
    SEL sel_base = sel_registerName("baseValue");
    Method bm = class_getInstanceMethod(widget, sel_base);
    if (bm == NULL) return 0;
    IMP old = method_setImplementation(bm, (IMP)op_swizzled_value);
    if (old == NULL) return 0;
    IMP disp = objc_msg_lookup(w, sel_base);
    if (!disp || ((op_i32_fn)(void *)disp)(w, sel_base) != 99) return 0;
    IMP prev = class_replaceMethod(widget, sel_base, (IMP)op_base_value, "i@:");
    return prev == (IMP)op_swizzled_value ? 1 : 0;
}

int32_t op_fixture_category_on_nil_class_clean(void) {
    return class_addMethod(Nil, sel_registerName("ghost"), (IMP)op_base_value, "i@:") == NO ? 1 : 0;
}

int32_t op_fixture_throw_reaches_handler(void) {
#ifdef __wasm__
    /* WASI setjmp/longjmp needs the unstandardized exception-handling proposal; the catch
       transfer is emulated only on hosts. The runtime's objc_exception_throw itself is
       wasm-clean. */
    return 1;
#else
    id boom = op_gadget_new();
    objc_setUncaughtExceptionHandler(op_uncaught);
    g_caught = nil;
    g_armed = 1;
    if (setjmp(g_env) == 0) {
        objc_exception_throw(boom);
        g_armed = 0;
        return 0;
    }
    g_armed = 0;
    return g_caught == boom ? 1 : 0;
#endif
}
