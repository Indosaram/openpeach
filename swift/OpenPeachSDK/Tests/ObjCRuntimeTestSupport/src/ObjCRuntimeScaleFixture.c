/* ObjCRuntimeScaleFixture.c — class-scale mixed Swift+ObjC registration against the shared table.
 * Declares the runtime C ABI directly (the objc headers interpose Apple's runtime on hosts). */

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
extern int snprintf(char *str, unsigned long size, const char *format, ...);

typedef struct objc_class *Class;
typedef struct objc_object *id;
typedef struct objc_selector *SEL;
typedef id (*IMP)(id, SEL, ...);
typedef bool BOOL;
#define nil ((id)0)
#define Nil ((Class)0)

extern Class op_objc_register_swift_class(const char *name, const char *super_name, size_t extra_bytes);
extern bool op_objc_add_method(Class cls, const char *sel_name, const char *types, IMP imp, bool is_class_method);
extern Class objc_getClass(const char *name);
extern int objc_getClassList(Class *buffer, int bufferCount);
extern id class_createInstance(Class cls, size_t extraBytes);
extern id object_dispose(id obj);
extern SEL sel_registerName(const char *str);
extern IMP objc_msg_lookup(id receiver, SEL op);
extern BOOL class_addMethod(Class cls, SEL name, IMP imp, const char *types);
extern BOOL class_respondsToSelector(Class cls, SEL sel);
extern id objc_retain(id obj);
extern void objc_release(id obj);
extern id objc_initWeak(id *location, id val);

extern void *_NSConcreteStackBlock[32];
extern void *_Block_copy(const void *);
extern void _Block_release(const void *);

typedef int64_t (*op_i64_fn)(id, SEL);

/* Scale provenance: Telegram iOS source footprint measured 2027-01-01 = 8,425 Swift + 979 ObjC
 * .m + 157 .mm files; the ObjC-visible class count a Telegram-scale app registers at boot is ~2,000. */
#define OP_SCALE_CLASS_COUNT 2000
#define OP_SCALE_METHODS_PER_CLASS 4
#define OP_SCALE_CATEGORY_PER_CLASS 1

#define OP_DEF_METHOD(N) \
    static int64_t op_scale_method_##N(id self, SEL _cmd) { (void)self; (void)_cmd; return (int64_t)N * 7 + 1; }
OP_DEF_METHOD(0) OP_DEF_METHOD(1) OP_DEF_METHOD(2) OP_DEF_METHOD(3)

static int64_t op_scale_category_method(id self, SEL _cmd) { (void)self; (void)_cmd; return 424242; }

static int g_scale_dealloc_count = 0;
static void op_scale_dealloc(id self, SEL _cmd) { (void)_cmd; g_scale_dealloc_count++; object_dispose(self); }

struct op_scale_block_desc { unsigned long reserved, size; };
struct op_scale_block {
    void *isa; int flags; int reserved;
    int64_t (*invoke)(struct op_scale_block *, int64_t);
    struct op_scale_block_desc *descriptor;
    int64_t captured;
};
static int64_t op_scale_block_invoke(struct op_scale_block *blk, int64_t arg) { return arg + blk->captured; }

int32_t op_fixture_scale_mixed_class_registration(void) {
    char name[64];
    char selname[64];
    int64_t expected[OP_SCALE_METHODS_PER_CLASS] = { 1, 8, 15, 22 };

    for (int i = 0; i < OP_SCALE_CLASS_COUNT; i++) {
        snprintf(name, sizeof name, "OPScaleCls%d", i);
        Class cls = op_objc_register_swift_class(name, "", 0);
        if (cls == Nil) return 0;
        for (int m = 0; m < OP_SCALE_METHODS_PER_CLASS; m++) {
            snprintf(selname, sizeof selname, "m%d", m);
            IMP imp = (m == 0) ? (IMP)op_scale_method_0
                    : (m == 1) ? (IMP)op_scale_method_1
                    : (m == 2) ? (IMP)op_scale_method_2
                               : (IMP)op_scale_method_3;
            if (!op_objc_add_method(cls, selname, "q@:", imp, false)) return 0;
        }
    }

    int listed = objc_getClassList(NULL, 0);
    if (listed < OP_SCALE_CLASS_COUNT) return 0;

    for (int i = 0; i < OP_SCALE_CLASS_COUNT; i++) {
        snprintf(name, sizeof name, "OPScaleCls%d", i);
        Class cls = objc_getClass(name);
        if (cls == Nil) return 0;
        id inst = class_createInstance(cls, 0);
        if (inst == nil) return 0;
        for (int m = 0; m < OP_SCALE_METHODS_PER_CLASS; m++) {
            snprintf(selname, sizeof selname, "m%d", m);
            SEL sel = sel_registerName(selname);
            IMP imp = objc_msg_lookup(inst, sel);
            if (!imp) return 0;
            if (((op_i64_fn)(void *)imp)(inst, sel) != expected[m]) return 0;
        }
        object_dispose(inst);
    }
    return 1;
}

/* Scale fixtures are self-sufficient: XCTest orders tests alphabetically, so the
 * categories/weak fixtures can run before the mixed-registration fixture. Register the
 * classes they need themselves; op_objc_register_swift_class is name-idempotent, so a
 * later mixed run re-registers nothing and class_addMethod replaces the same SEL. */
static int op_scale_ensure_classes(void) {
    char name[64];
    for (int i = 0; i < OP_SCALE_CLASS_COUNT; i++) {
        snprintf(name, sizeof name, "OPScaleCls%d", i);
        if (op_objc_register_swift_class(name, "", 0) == Nil) return 0;
    }
    return 1;
}

int32_t op_fixture_scale_categories(void) {
    if (!op_scale_ensure_classes()) return 0;
    char name[64];
    SEL cat_sel = sel_registerName("opCategoryValue");
    for (int i = 0; i < OP_SCALE_CLASS_COUNT; i++) {
        snprintf(name, sizeof name, "OPScaleCls%d", i);
        Class cls = objc_getClass(name);
        if (cls == Nil) return 0;
        if (!class_addMethod(cls, cat_sel, (IMP)op_scale_category_method, "q@:")) return 0;
        if (!class_respondsToSelector(cls, cat_sel)) return 0;
        id inst = class_createInstance(cls, 0);
        if (inst == nil) return 0;
        IMP imp = objc_msg_lookup(inst, cat_sel);
        if (!imp || ((op_i64_fn)(void *)imp)(inst, cat_sel) != 424242) return 0;
        object_dispose(inst);
    }
    return 1;
}

int32_t op_fixture_scale_blocks(void) {
    static struct op_scale_block_desc desc = { 0, sizeof(struct op_scale_block) };
    int64_t total = 0;
    for (int i = 0; i < OP_SCALE_CLASS_COUNT; i++) {
        struct op_scale_block stack_blk;
        stack_blk.isa = (void *)_NSConcreteStackBlock;
        stack_blk.flags = 0;
        stack_blk.reserved = 0;
        stack_blk.invoke = op_scale_block_invoke;
        stack_blk.descriptor = &desc;
        stack_blk.captured = i;
        void *heap_blk = _Block_copy(&stack_blk);
        if (heap_blk == NULL || heap_blk == &stack_blk) return 0;
        typedef int64_t (*blk_fn)(void *, int64_t);
        total += ((blk_fn)((struct op_scale_block *)heap_blk)->invoke)(heap_blk, 1);
        _Block_release(heap_blk);
    }
    int64_t expected = (int64_t)OP_SCALE_CLASS_COUNT + ((int64_t)OP_SCALE_CLASS_COUNT * (OP_SCALE_CLASS_COUNT - 1)) / 2;
    return total == expected ? 1 : 0;
}

int32_t op_fixture_scale_weak_refs(void) {
    if (!op_scale_ensure_classes()) return 0;
    char name[64];
    int nilled_count = 0;
    for (int i = 0; i < 200; i++) {
        snprintf(name, sizeof name, "OPScaleCls%d", i);
        Class cls = objc_getClass(name);
        if (cls == Nil) return 0;
        op_objc_add_method(cls, "dealloc", "v@:", (IMP)op_scale_dealloc, false);
        id obj = objc_retain(class_createInstance(cls, 0));
        if (obj == nil) return 0;
        id weak_ref = nil;
        objc_initWeak(&weak_ref, obj);
        if (weak_ref != obj) return 0;
        g_scale_dealloc_count = 0;
        for (int k = 0; k < 8 && g_scale_dealloc_count == 0; k++) {
            objc_release(obj);
        }
        if (weak_ref != nil) return 0;
        nilled_count++;
    }
    return nilled_count == 200 ? 1 : 0;
}
