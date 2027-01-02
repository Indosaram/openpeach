/*
 * OpenPeach Clean-Room Minimal Objective-C Runtime (GNUstep 1.9 ABI)
 *
 * Targets Clang `-fobjc-runtime=gnustep-1.9 -fobjc-arc -fblocks -fno-exceptions`
 * on `wasm32-unknown-wasip1` (single-threaded WASI).
 */

#include <objc/message.h>
#include <objc/objc.h>
#include <objc/runtime.h>
#include <op_objc_facade.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/*
 * Hidden visibility keeps the runtime's objc_ and class_ symbols from interposing the host's
 * libobjc when this file is linked into a host binary that also loads Apple's Objective-C runtime
 * (e.g. an XCTest bundle). Without it, Apple's runtime resolves objc_retain/objc_release to these
 * definitions, and op_is_immortal_object dereferences a tagged Apple isa in strcmp and crashes.
 * On wasm32-unknown-wasip1 (the runtime's real target) the attribute is a no-op: there is no
 * second Objective-C runtime to conflict with, and the linker keeps the symbols reachable.
 */
#if defined(__GNUC__)
#pragma GCC visibility push(hidden)
#endif

/* ============================================================================
 * 1. GNUstep 1.9 ABI Structures (verified against Clang 21 wasm32 IR)
 * ============================================================================ */

enum {
    OP_CLS_CLASS       = 0x0001UL,
    OP_CLS_META        = 0x0002UL,
    OP_CLS_INITIALIZED = 0x0004UL,
    OP_CLS_POSING      = 0x0008UL,
    OP_CLS_ABI2        = 0x0010UL,
    OP_CLS_RESOLVED    = 0x1000UL,
    OP_CLS_DYNAMIC     = 0x2000UL,
    OP_CLS_LOADED      = 0x4000UL,
    OP_CLS_INITIALIZING = 0x8000UL
};

struct objc_ivar {
    const char *name;
    const char *type;
    int32_t offset;
};

struct objc_ivar_list {
    int32_t count;
    struct objc_ivar list[1];
};

struct objc_method {
    SEL name;
    const char *types;
    IMP imp;
};

struct objc_method_list {
    struct objc_method_list *next;
    int32_t count;
    struct objc_method methods[1];
};

struct objc_protocol_method_list {
    int32_t count;
    struct objc_method_description list[1];
};

struct objc_protocol_list {
    struct objc_protocol_list *next;
    int32_t count;
    Protocol *list[1];
};

struct objc_protocol {
    Class isa;
    const char *name;
    struct objc_protocol_list *protocol_list;
    struct objc_protocol_method_list *instance_methods;
    struct objc_protocol_method_list *class_methods;
    struct objc_protocol_method_list *optional_instance_methods;
    struct objc_protocol_method_list *optional_class_methods;
    void *properties;
    void *optional_properties;
};

struct objc_category {
    const char *category_name;
    const char *class_name;
    struct objc_method_list *instance_methods;
    struct objc_method_list *class_methods;
    struct objc_protocol_list *protocols;
};

/* Exact 18-field GNUstep 1.9 class layout (72 bytes on wasm32) */
struct objc_class {
    struct objc_class *isa;
    struct objc_class *super_class;
    const char *name;
    long version;
    unsigned long info;
    long instance_size;
    struct objc_ivar_list *ivars;
    struct objc_method_list *methods;
    void *dtable;
    struct objc_class *subclass_list;
    struct objc_class *sibling_class;
    struct objc_protocol_list *protocols;
    void *gc_object_type;
    unsigned long abi_version;
    int **ivar_offsets;
    void *properties;
    int32_t strong_pointers;
    int32_t weak_pointers;
};

struct objc_static_instances {
    const char *class_name;
    id instances[1];
};

struct objc_symtab_abi_8 {
    unsigned long sel_ref_cnt;
    struct objc_selector *refs;
    uint16_t cls_def_cnt;
    uint16_t cat_def_cnt;
    void *defs[1];
};

struct objc_module_abi_8 {
    unsigned long version;
    unsigned long size;
    const char *name;
    struct objc_symtab_abi_8 *symtab;
    unsigned long flags;
};

struct op_constant_string {
    Class isa;
    const char *c_string;
    uint32_t length;
};

/* ============================================================================
 * 2. Internal Utilities & String Hashing
 * ============================================================================ */

static uint32_t op_hash_str(const char *s) {
    uint32_t h = 2166136261u;
    if (!s) return h;
    while (*s) {
        h ^= (uint8_t)(*s++);
        h *= 16777619u;
    }
    return h;
}

static char *op_strdup(const char *s) {
    if (!s) return NULL;
    size_t n = strlen(s) + 1;
    char *copy = (char *)malloc(n);
    if (copy) memcpy(copy, s, n);
    return copy;
}

static const char *op_sel_raw_name(SEL sel) {
    if (!sel) return NULL;
    /* In GNUstep 1.9, a SEL pointer points to `struct objc_selector { name, types }`. */
    return sel->name;
}

/* ============================================================================
 * 3. Selector Interning Table
 * ============================================================================ */

typedef struct op_sel_entry {
    struct objc_selector sel;
    struct op_sel_entry *next;
} op_sel_entry_t;

#define OP_SEL_BUCKETS 256
static op_sel_entry_t *g_sel_buckets[OP_SEL_BUCKETS];

static SEL op_intern_selector(const char *name, const char *types) {
    if (!name) return NULL;
    uint32_t idx = op_hash_str(name) & (OP_SEL_BUCKETS - 1);
    for (op_sel_entry_t *e = g_sel_buckets[idx]; e != NULL; e = e->next) {
        if (strcmp(e->sel.name, name) == 0) {
            if (!e->sel.types && types) {
                e->sel.types = op_strdup(types);
            }
            return &e->sel;
        }
    }
    op_sel_entry_t *entry = (op_sel_entry_t *)calloc(1, sizeof(op_sel_entry_t));
    if (!entry) return NULL;
    entry->sel.name = op_strdup(name);
    entry->sel.types = types ? op_strdup(types) : NULL;
    entry->next = g_sel_buckets[idx];
    g_sel_buckets[idx] = entry;
    return &entry->sel;
}

const char *sel_getName(SEL sel) {
    const char *n = op_sel_raw_name(sel);
    return n ? n : "<null selector>";
}

SEL sel_registerName(const char *str) {
    return op_intern_selector(str, NULL);
}

SEL sel_registerTypedName_np(const char *str, const char *types) {
    return op_intern_selector(str, types);
}

SEL sel_getUid(const char *str) {
    return sel_registerName(str);
}

BOOL sel_isEqual(SEL lhs, SEL rhs) {
    if (lhs == rhs) return YES;
    const char *ln = op_sel_raw_name(lhs);
    const char *rn = op_sel_raw_name(rhs);
    if (!ln || !rn) return NO;
    return strcmp(ln, rn) == 0 ? YES : NO;
}

/* ============================================================================
 * 4. Class, Category, and Protocol Registries
 * ============================================================================ */

typedef struct op_class_node {
    Class cls;
    struct op_class_node *next;
} op_class_node_t;

typedef struct op_pending_cat {
    struct objc_category *cat;
    struct op_pending_cat *next;
} op_pending_cat_t;

typedef struct op_protocol_node {
    Protocol *proto;
    struct op_protocol_node *next;
} op_protocol_node_t;

#define OP_CLS_BUCKETS 128
static op_class_node_t *g_class_buckets[OP_CLS_BUCKETS];
static size_t g_class_count = 0;
static op_pending_cat_t *g_pending_cats = NULL;
static op_protocol_node_t *g_protocols = NULL;

static void op_bootstrap_builtin_classes(void);
static int g_builtins_bootstrapped = 0;

static Class op_find_class_raw(const char *name) {
    if (!name) return Nil;
    uint32_t idx = op_hash_str(name) & (OP_CLS_BUCKETS - 1);
    for (op_class_node_t *n = g_class_buckets[idx]; n != NULL; n = n->next) {
        if (n->cls && n->cls->name && strcmp(n->cls->name, name) == 0) {
            return n->cls;
        }
    }
    return Nil;
}

static void op_register_class_raw(Class cls) {
    if (!cls || !cls->name) return;
    if (op_find_class_raw(cls->name) != Nil) return;
    uint32_t idx = op_hash_str(cls->name) & (OP_CLS_BUCKETS - 1);
    op_class_node_t *node = (op_class_node_t *)calloc(1, sizeof(op_class_node_t));
    if (!node) return;
    node->cls = cls;
    node->next = g_class_buckets[idx];
    g_class_buckets[idx] = node;
    g_class_count++;
}

static void op_register_protocol_internal(Protocol *proto) {
    if (!proto || !proto->name) return;
    for (op_protocol_node_t *n = g_protocols; n != NULL; n = n->next) {
        if (n->proto == proto || (n->proto->name && strcmp(n->proto->name, proto->name) == 0)) {
            return;
        }
    }
    op_protocol_node_t *node = (op_protocol_node_t *)calloc(1, sizeof(op_protocol_node_t));
    if (!node) return;
    node->proto = proto;
    node->next = g_protocols;
    g_protocols = node;

    if (proto->protocol_list) {
        for (struct objc_protocol_list *pl = proto->protocol_list; pl != NULL; pl = pl->next) {
            for (int32_t i = 0; i < pl->count; i++) {
                op_register_protocol_internal(pl->list[i]);
            }
        }
    }
}

static void op_register_protocol_list(struct objc_protocol_list *plist) {
    for (struct objc_protocol_list *pl = plist; pl != NULL; pl = pl->next) {
        for (int32_t i = 0; i < pl->count; i++) {
            op_register_protocol_internal(pl->list[i]);
        }
    }
}

static void op_normalize_method_list(struct objc_method_list *mlist) {
    for (struct objc_method_list *ml = mlist; ml != NULL; ml = ml->next) {
        for (int32_t i = 0; i < ml->count; i++) {
            /* In Clang gnustep-1.9 static method lists, ml->methods[i].name is initially a `const char *`! */
            const char *raw = (const char *)ml->methods[i].name;
            if (raw) {
                ml->methods[i].name = op_intern_selector(raw, ml->methods[i].types);
            }
        }
    }
}

static void op_prepend_method_list(Class cls, struct objc_method_list *mlist) {
    if (!cls || !mlist) return;
    struct objc_method_list *tail = mlist;
    while (tail->next != NULL) {
        tail = tail->next;
    }
    tail->next = cls->methods;
    cls->methods = mlist;
}

static void op_prepend_protocol_list(Class cls, struct objc_protocol_list *plist) {
    if (!cls || !plist) return;
    op_register_protocol_list(plist);
    struct objc_protocol_list *tail = plist;
    while (tail->next != NULL) {
        tail = tail->next;
    }
    tail->next = cls->protocols;
    cls->protocols = plist;
}

static void op_patch_ivar_offsets(Class cls) {
    if (!cls) return;
    long super_size = 0;
    if (cls->super_class) {
        super_size = cls->super_class->instance_size;
        if (super_size < 0) super_size = -super_size;
    }

    if (cls->instance_size < 0) {
        /* Root class with negative instance_size in gnustep-1.9 ABI: abs value is exact size. */
        cls->instance_size = -cls->instance_size;
    } else if (cls->super_class) {
        /* Non-fragile subclass: shift ivar offsets by superclass instance size. */
        int32_t shift = (int32_t)super_size;
        if (cls->ivars && shift > 0) {
            for (int32_t i = 0; i < cls->ivars->count; i++) {
                cls->ivars->list[i].offset += shift;
                if (cls->ivar_offsets && cls->ivar_offsets[i]) {
                    *(cls->ivar_offsets[i]) = cls->ivars->list[i].offset;
                }
            }
        }
        cls->instance_size = super_size + cls->instance_size;
    }

    if (cls->instance_size < (long)sizeof(struct objc_object)) {
        cls->instance_size = (long)sizeof(struct objc_object);
    }
}

static void op_resolve_class_hierarchy(Class cls) {
    if (!cls || (cls->info & OP_CLS_RESOLVED)) return;

    /* Before resolution, Clang stores superclass name as `const char *` in cls->super_class. */
    const char *super_name = (const char *)cls->super_class;
    Class super_cls = Nil;
    if (super_name && super_name[0] != '\0') {
        super_cls = op_find_class_raw(super_name);
        if (!super_cls) {
            /* Superclass not loaded yet; defer resolution. */
            return;
        }
        if (!(super_cls->info & OP_CLS_RESOLVED)) {
            op_resolve_class_hierarchy(super_cls);
            if (!(super_cls->info & OP_CLS_RESOLVED)) return;
        }
    }

    cls->super_class = super_cls;
    op_patch_ivar_offsets(cls);

    /* Wire metaclass hierarchy */
    Class meta = cls->isa;
    if (meta) {
        meta->info |= OP_CLS_META;
        if (super_cls && super_cls->isa) {
            meta->super_class = super_cls->isa;
            Class root_meta = super_cls->isa;
            while (root_meta->super_class && (root_meta->super_class->info & OP_CLS_META)) {
                root_meta = root_meta->super_class;
            }
            meta->isa = root_meta;
        } else {
            /* Root class: metaclass inherits from root class itself, isa points to self. */
            meta->super_class = cls;
            meta->isa = meta;
        }
        meta->info |= OP_CLS_RESOLVED;
    }

    if (super_cls) {
        cls->sibling_class = super_cls->subclass_list;
        super_cls->subclass_list = cls;
    }

    cls->info |= OP_CLS_RESOLVED;
}

static void op_call_load_for_methods(Class cls, struct objc_method_list *mlist) {
    if (!cls || !mlist) return;
    SEL sel_load = sel_registerName("load");
    for (struct objc_method_list *ml = mlist; ml != NULL; ml = ml->next) {
        for (int32_t i = 0; i < ml->count; i++) {
            if (sel_isEqual(ml->methods[i].name, sel_load) && ml->methods[i].imp) {
                typedef void (*load_fn_t)(id, SEL);
                ((load_fn_t)(void *)ml->methods[i].imp)((id)cls, sel_load);
                return;
            }
        }
    }
}

static void op_attach_category(struct objc_category *cat) {
    if (!cat || !cat->class_name) return;
    if (cat->protocols) {
        op_register_protocol_list(cat->protocols);
    }
    /* Clang emits a synthetic category for standalone protocols. */
    if (strcmp(cat->class_name, "__ObjC_Protocol_Holder_Ugly_Hack") == 0) {
        return;
    }

    Class cls = op_find_class_raw(cat->class_name);
    if (!cls || !(cls->info & OP_CLS_RESOLVED)) {
        op_pending_cat_t *pc = (op_pending_cat_t *)calloc(1, sizeof(op_pending_cat_t));
        if (pc) {
            pc->cat = cat;
            pc->next = g_pending_cats;
            g_pending_cats = pc;
        }
        return;
    }

    if (cat->instance_methods) {
        op_normalize_method_list(cat->instance_methods);
        op_prepend_method_list(cls, cat->instance_methods);
    }
    if (cat->class_methods && cls->isa) {
        op_normalize_method_list(cat->class_methods);
        op_prepend_method_list(cls->isa, cat->class_methods);
        op_call_load_for_methods(cls, cat->class_methods);
    }
    if (cat->protocols) {
        op_prepend_protocol_list(cls, cat->protocols);
    }
}

static void op_resolve_all_pending(void) {
    int progress = 1;
    while (progress) {
        progress = 0;
        for (int b = 0; b < OP_CLS_BUCKETS; b++) {
            for (op_class_node_t *n = g_class_buckets[b]; n != NULL; n = n->next) {
                if (n->cls && !(n->cls->info & OP_CLS_RESOLVED)) {
                    op_resolve_class_hierarchy(n->cls);
                    if (n->cls->info & OP_CLS_RESOLVED) {
                        progress = 1;
                    }
                }
            }
        }
    }

    /* Trigger +load once for every newly resolved class */
    for (int b = 0; b < OP_CLS_BUCKETS; b++) {
        for (op_class_node_t *n = g_class_buckets[b]; n != NULL; n = n->next) {
            Class cls = n->cls;
            if (cls && (cls->info & OP_CLS_RESOLVED) && !(cls->info & OP_CLS_LOADED)) {
                cls->info |= OP_CLS_LOADED;
                if (cls->isa && cls->isa->methods) {
                    op_call_load_for_methods(cls, cls->isa->methods);
                }
            }
        }
    }

    /* Retry pending categories */
    op_pending_cat_t **pp = &g_pending_cats;
    while (*pp) {
        op_pending_cat_t *cur = *pp;
        Class cls = op_find_class_raw(cur->cat->class_name);
        if (cls && (cls->info & OP_CLS_RESOLVED)) {
            *pp = cur->next;
            struct objc_category *cat = cur->cat;
            free(cur);
            op_attach_category(cat);
        } else {
            pp = &cur->next;
        }
    }
}

void __objc_exec_class(struct objc_module_abi_8 *module) {
    op_bootstrap_builtin_classes();
    if (!module || !module->symtab) return;

    struct objc_symtab_abi_8 *symtab = module->symtab;

    /* 1. Intern module selectors */
    if (symtab->refs) {
        for (unsigned long i = 0; symtab->refs[i].name != NULL; i++) {
            op_intern_selector(symtab->refs[i].name, symtab->refs[i].types);
        }
    }

    /* 2. Register classes */
    for (uint16_t i = 0; i < symtab->cls_def_cnt; i++) {
        Class cls = (Class)symtab->defs[i];
        if (!cls) continue;
        if (cls->methods) op_normalize_method_list(cls->methods);
        if (cls->isa && cls->isa->methods) op_normalize_method_list(cls->isa->methods);
        if (cls->protocols) op_register_protocol_list(cls->protocols);
        op_register_class_raw(cls);
    }

    /* 3. Resolve hierarchies & call +load */
    op_resolve_all_pending();

    /* 4. Attach categories */
    for (uint16_t i = 0; i < symtab->cat_def_cnt; i++) {
        struct objc_category *cat = (struct objc_category *)symtab->defs[symtab->cls_def_cnt + i];
        op_attach_category(cat);
    }

    /* 5. Wire static instances (e.g. NXConstantString / NSConstantString literals) */
    struct objc_static_instances **statics =
        (struct objc_static_instances **)symtab->defs[symtab->cls_def_cnt + symtab->cat_def_cnt];
    if (statics) {
        for (size_t i = 0; statics[i] != NULL; i++) {
            Class cls = op_find_class_raw(statics[i]->class_name);
            if (!cls) cls = op_find_class_raw("NSConstantString");
            if (!cls) continue;
            for (size_t j = 0; statics[i]->instances[j] != NULL; j++) {
                statics[i]->instances[j]->isa = cls;
            }
        }
    }
}

/* ============================================================================
 * 5. Method Lookup, Lazy +initialize, and Dispatch
 * ============================================================================ */

static id op_nil_imp(id self, SEL _cmd, ...) {
    (void)self;
    (void)_cmd;
    return nil;
}

static struct objc_slot g_nil_slot = {
    NULL,
    NULL,
    NULL,
    0,
    (IMP)op_nil_imp
};

static struct objc_method *op_find_method_in_class_only(Class cls, SEL sel) {
    if (!cls || !sel) return NULL;
    for (struct objc_method_list *ml = cls->methods; ml != NULL; ml = ml->next) {
        for (int32_t i = 0; i < ml->count; i++) {
            if (sel_isEqual(ml->methods[i].name, sel)) {
                return &ml->methods[i];
            }
        }
    }
    return NULL;
}

static struct objc_method *op_lookup_method_chain(Class start_cls, SEL sel, Class *out_owner) {
    for (Class c = start_cls; c != Nil; c = c->super_class) {
        struct objc_method *m = op_find_method_in_class_only(c, sel);
        if (m) {
            if (out_owner) *out_owner = c;
            return m;
        }
    }
    return NULL;
}

static void op_ensure_initialized(Class cls) {
    if (!cls) return;
    /* Always initialize on the non-metaclass representation */
    Class target = cls;
    if (target->info & OP_CLS_META) {
        Class inst = op_find_class_raw(target->name);
        if (inst) target = inst;
    }
    if (target->info & (OP_CLS_INITIALIZED | OP_CLS_INITIALIZING)) return;
    if (target->super_class) {
        op_ensure_initialized(target->super_class);
    }
    target->info |= OP_CLS_INITIALIZING;
    SEL sel_init = sel_registerName("initialize");
    if (target->isa) {
        struct objc_method *m = op_find_method_in_class_only(target->isa, sel_init);
        if (m && m->imp) {
            typedef void (*init_fn_t)(id, SEL);
            ((init_fn_t)(void *)m->imp)((id)target, sel_init);
        }
    }
    target->info &= ~OP_CLS_INITIALIZING;
    target->info |= OP_CLS_INITIALIZED;
}

/* Ring buffer of dispatch slots returned by objc_msg_lookup_sender / objc_slot_lookup_super */
#define OP_SLOT_RING_SIZE 64
static struct objc_slot g_slot_ring[OP_SLOT_RING_SIZE];
static uint32_t g_slot_ring_idx = 0;

static struct objc_slot *op_alloc_slot(Class owner, Class cachedFor, const char *types, IMP imp) {
    struct objc_slot *slot = &g_slot_ring[g_slot_ring_idx++ & (OP_SLOT_RING_SIZE - 1)];
    slot->owner = owner;
    slot->cachedFor = cachedFor;
    slot->types = types;
    slot->version = 0;
    slot->method = imp ? imp : (IMP)op_nil_imp;
    return slot;
}

static int g_resolve_depth = 0;
static int g_forward_depth = 0;

static bool op_is_forwarding_meta_sel(SEL op) {
    const char *name = sel_getName(op);
    if (!name) return false;
    return strcmp(name, "resolveInstanceMethod:") == 0 ||
           strcmp(name, "resolveClassMethod:") == 0 ||
           strcmp(name, "forwardingTargetForSelector:") == 0;
}

static struct objc_method *op_resolve_and_forward_ex(
    id *io_receiver,
    SEL op,
    Class *out_owner,
    bool allow_forwarding
) {
    if (!io_receiver || !(*io_receiver) || !(*io_receiver)->isa || !op) {
        return NULL;
    }
    id receiver = *io_receiver;
    Class cls = receiver->isa;
    op_ensure_initialized(cls);

    struct objc_method *m = op_lookup_method_chain(cls, op, out_owner);
    if (m && m->imp) return m;

    if (op_is_forwarding_meta_sel(op)) {
        return NULL;
    }

    /* Step 1: Dynamic Method Resolution (`resolveInstanceMethod:` / `resolveClassMethod:`) */
    if (g_resolve_depth < 4) {
        g_resolve_depth++;
        bool resolved = false;
        if (cls->info & OP_CLS_META) {
            SEL sel_resolve_cls = sel_registerName("resolveClassMethod:");
            struct objc_method *rm = op_lookup_method_chain(cls, sel_resolve_cls, NULL);
            if (rm && rm->imp) {
                typedef BOOL (*resolve_fn_t)(id, SEL, SEL);
                resolved = ((resolve_fn_t)(void *)rm->imp)(receiver, sel_resolve_cls, op) != NO;
            }
        } else if (cls->isa) {
            SEL sel_resolve_inst = sel_registerName("resolveInstanceMethod:");
            struct objc_method *rm = op_lookup_method_chain(cls->isa, sel_resolve_inst, NULL);
            if (rm && rm->imp) {
                typedef BOOL (*resolve_fn_t)(id, SEL, SEL);
                resolved = ((resolve_fn_t)(void *)rm->imp)((id)cls, sel_resolve_inst, op) != NO;
            }
        }
        g_resolve_depth--;
        if (resolved) {
            m = op_lookup_method_chain(cls, op, out_owner);
            if (m && m->imp) return m;
        }
    }

    /* Step 2: Fast Forwarding (`forwardingTargetForSelector:`) — only when caller can update receiver. */
    if (allow_forwarding && g_forward_depth < 4) {
        SEL sel_fwd = sel_registerName("forwardingTargetForSelector:");
        struct objc_method *fm = op_lookup_method_chain(cls, sel_fwd, NULL);
        if (fm && fm->imp) {
            g_forward_depth++;
            typedef id (*fwd_fn_t)(id, SEL, SEL);
            id target = ((fwd_fn_t)(void *)fm->imp)(receiver, sel_fwd, op);
            if (target && target != receiver && target->isa) {
                *io_receiver = target;
                struct objc_method *tm = op_resolve_and_forward_ex(io_receiver, op, out_owner, true);
                g_forward_depth--;
                return tm;
            }
            g_forward_depth--;
        }
    }

    return NULL;
}

static struct objc_method *op_resolve_and_forward(id *io_receiver, SEL op, Class *out_owner) {
    return op_resolve_and_forward_ex(io_receiver, op, out_owner, true);
}

IMP objc_msg_lookup(id receiver, SEL op) {
    if (!receiver || !receiver->isa || !op) return (IMP)op_nil_imp;
    id resolved_receiver = receiver;
    /* Only resolve on receiver's own class: never return a forwarding target's IMP for receiver. */
    struct objc_method *m = op_resolve_and_forward_ex(&resolved_receiver, op, NULL, false);
    if (!m || !m->imp || resolved_receiver != receiver) return (IMP)op_nil_imp;
    return m->imp;
}

IMP objc_msg_lookup_super(struct objc_super *super_ctx, SEL op) {
    if (!super_ctx || !super_ctx->receiver || !super_ctx->super_class || !op) {
        return (IMP)op_nil_imp;
    }
    op_ensure_initialized(super_ctx->super_class);
    struct objc_method *m = op_lookup_method_chain(super_ctx->super_class, op, NULL);
    return (m && m->imp) ? m->imp : (IMP)op_nil_imp;
}

struct objc_slot *objc_msg_lookup_sender(id *receiver, SEL op, id sender) {
    (void)sender;
    if (!receiver || !(*receiver) || !(*receiver)->isa || !op) {
        return &g_nil_slot;
    }
    Class owner = Nil;
    struct objc_method *m = op_resolve_and_forward(receiver, op, &owner);
    if (!m || !m->imp) {
        return &g_nil_slot;
    }
    return op_alloc_slot(owner, (*receiver)->isa, m->types, m->imp);
}

struct objc_slot *objc_slot_lookup_super(struct objc_super *super_ctx, SEL op) {
    if (!super_ctx || !super_ctx->receiver || !super_ctx->super_class || !op) {
        return &g_nil_slot;
    }
    Class start_cls = super_ctx->super_class;
    op_ensure_initialized(start_cls);
    Class owner = Nil;
    struct objc_method *m = op_lookup_method_chain(start_cls, op, &owner);
    if (!m || !m->imp) {
        return &g_nil_slot;
    }
    return op_alloc_slot(owner, start_cls, m->types, m->imp);
}

/* Nil-safe typed dispatch helpers (support resolveInstanceMethod: & forwardingTargetForSelector:) */
void op_objc_send_void(id receiver, SEL op) {
    if (!receiver) return;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return;
    typedef void (*fn_t)(id, SEL);
    ((fn_t)(void *)m->imp)(receiver, op);
}

id op_objc_send_id(id receiver, SEL op) {
    if (!receiver) return nil;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return nil;
    typedef id (*fn_t)(id, SEL);
    return ((fn_t)(void *)m->imp)(receiver, op);
}

id op_objc_send_id_id(id receiver, SEL op, id arg0) {
    if (!receiver) return nil;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return nil;
    typedef id (*fn_t)(id, SEL, id);
    return ((fn_t)(void *)m->imp)(receiver, op, arg0);
}

void op_objc_send_void_id(id receiver, SEL op, id arg0) {
    if (!receiver) return;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return;
    typedef void (*fn_t)(id, SEL, id);
    ((fn_t)(void *)m->imp)(receiver, op, arg0);
}

int32_t op_objc_send_i32(id receiver, SEL op) {
    if (!receiver) return 0;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return 0;
    typedef int32_t (*fn_t)(id, SEL);
    return ((fn_t)(void *)m->imp)(receiver, op);
}

double op_objc_send_f64(id receiver, SEL op) {
    if (!receiver) return 0.0;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return 0.0;
    typedef double (*fn_t)(id, SEL);
    return ((fn_t)(void *)m->imp)(receiver, op);
}

void op_objc_send_void_4f64(id receiver, SEL op, double a, double b, double c, double d) {
    if (!receiver) return;
    struct objc_method *m = op_resolve_and_forward(&receiver, op, NULL);
    if (!m || !m->imp || m->imp == (IMP)op_nil_imp) return;
    typedef void (*fn_t)(id, SEL, double, double, double, double);
    ((fn_t)(void *)m->imp)(receiver, op, a, b, c, d);
}

/* ============================================================================
 * 6. ARC Refcounting, Autorelease Pool, Zeroing Weak Refs & Associated Objects
 * ============================================================================ */

typedef struct op_rc_entry {
    id obj;
    int32_t refcount;
    bool deallocating;
    struct op_rc_entry *next;
} op_rc_entry_t;

#define OP_RC_BUCKETS 256
static op_rc_entry_t *g_rc_buckets[OP_RC_BUCKETS];

static uint32_t op_hash_ptr(const void *p) {
    uintptr_t v = (uintptr_t)p;
    v ^= v >> 16;
    v *= 0x45d9f3bu;
    v ^= v >> 16;
    return (uint32_t)v;
}

static op_rc_entry_t *op_rc_find(id obj) {
    if (!obj) return NULL;
    uint32_t idx = op_hash_ptr(obj) & (OP_RC_BUCKETS - 1);
    for (op_rc_entry_t *e = g_rc_buckets[idx]; e != NULL; e = e->next) {
        if (e->obj == obj) return e;
    }
    return NULL;
}

static op_rc_entry_t *op_rc_register(id obj, int32_t initial_rc) {
    if (!obj) return NULL;
    op_rc_entry_t *existing = op_rc_find(obj);
    if (existing) {
        existing->refcount = initial_rc;
        existing->deallocating = false;
        return existing;
    }
    uint32_t idx = op_hash_ptr(obj) & (OP_RC_BUCKETS - 1);
    op_rc_entry_t *e = (op_rc_entry_t *)calloc(1, sizeof(op_rc_entry_t));
    if (!e) return NULL;
    e->obj = obj;
    e->refcount = initial_rc;
    e->deallocating = false;
    e->next = g_rc_buckets[idx];
    g_rc_buckets[idx] = e;
    return e;
}

static void op_rc_remove(id obj) {
    if (!obj) return;
    uint32_t idx = op_hash_ptr(obj) & (OP_RC_BUCKETS - 1);
    op_rc_entry_t **pp = &g_rc_buckets[idx];
    while (*pp) {
        if ((*pp)->obj == obj) {
            op_rc_entry_t *victim = *pp;
            *pp = victim->next;
            free(victim);
            return;
        }
        pp = &(*pp)->next;
    }
}

/* Zeroing weak reference table */
typedef struct op_weak_entry {
    id *location;
    id target;
    struct op_weak_entry *next;
} op_weak_entry_t;

static op_weak_entry_t *g_weak_entries = NULL;

static void op_weak_zero_all_for_target(id target) {
    if (!target) return;
    op_weak_entry_t **pp = &g_weak_entries;
    while (*pp) {
        op_weak_entry_t *e = *pp;
        if (e->target == target) {
            if (e->location) {
                *(e->location) = nil;
            }
            *pp = e->next;
            free(e);
        } else {
            pp = &e->next;
        }
    }
}

static void op_weak_unregister_location(id *location) {
    if (!location) return;
    op_weak_entry_t **pp = &g_weak_entries;
    while (*pp) {
        op_weak_entry_t *e = *pp;
        if (e->location == location) {
            *pp = e->next;
            free(e);
            return;
        }
        pp = &e->next;
    }
}

static void op_weak_unregister_range(const void *base, size_t size) {
    if (!base || size == 0) return;
    uintptr_t start = (uintptr_t)base;
    uintptr_t end = start + size;
    if (end < start) end = UINTPTR_MAX;
    op_weak_entry_t **pp = &g_weak_entries;
    while (*pp) {
        op_weak_entry_t *e = *pp;
        uintptr_t loc = (uintptr_t)e->location;
        if (loc >= start && loc < end) {
            *pp = e->next;
            free(e);
        } else {
            pp = &e->next;
        }
    }
}

static void op_weak_register_location(id *location, id target) {
    if (!location) return;
    op_weak_unregister_location(location);
    if (!target) {
        *location = nil;
        return;
    }
    op_rc_entry_t *rc = op_rc_find(target);
    if (rc && rc->deallocating) {
        *location = nil;
        return;
    }
    op_weak_entry_t *e = (op_weak_entry_t *)calloc(1, sizeof(op_weak_entry_t));
    if (!e) {
        *location = nil;
        return;
    }
    e->location = location;
    e->target = target;
    e->next = g_weak_entries;
    g_weak_entries = e;
    *location = target;
}

id objc_initWeak(id *location, id val) {
    if (!location) return nil;
    *location = nil;
    if (!val) return nil;
    return objc_storeWeak(location, val);
}

id objc_storeWeak(id *location, id val) {
    if (!location) return nil;
    op_weak_register_location(location, val);
    return *location;
}

id objc_loadWeakRetained(id *location) {
    if (!location) return nil;
    id val = *location;
    if (!val) return nil;
    op_rc_entry_t *rc = op_rc_find(val);
    if (rc && rc->deallocating) {
        return nil;
    }
    return objc_retain(val);
}

id objc_loadWeak(id *location) {
    return objc_autorelease(objc_loadWeakRetained(location));
}

void objc_destroyWeak(id *location) {
    if (!location) return;
    op_weak_unregister_location(location);
    *location = nil;
}

void objc_copyWeak(id *to, id *from) {
    if (!to) return;
    id val = from ? objc_loadWeakRetained(from) : nil;
    objc_initWeak(to, val);
    objc_release(val);
}

void objc_moveWeak(id *to, id *from) {
    objc_copyWeak(to, from);
    objc_destroyWeak(from);
}

/* Associated Objects */
typedef struct op_assoc_entry {
    id object;
    const void *key;
    id value;
    objc_AssociationPolicy policy;
    struct op_assoc_entry *next;
} op_assoc_entry_t;

static op_assoc_entry_t *g_assoc_entries = NULL;

static bool op_assoc_is_retained(objc_AssociationPolicy policy) {
    return policy == OBJC_ASSOCIATION_RETAIN_NONATOMIC ||
           policy == OBJC_ASSOCIATION_RETAIN ||
           policy == OBJC_ASSOCIATION_COPY_NONATOMIC ||
           policy == OBJC_ASSOCIATION_COPY;
}

static bool op_assoc_is_copy(objc_AssociationPolicy policy) {
    return policy == OBJC_ASSOCIATION_COPY_NONATOMIC ||
           policy == OBJC_ASSOCIATION_COPY;
}

extern void *_NSConcreteStackBlock[32];
extern void *_NSConcreteGlobalBlock[32];
extern void *_NSConcreteMallocBlock[32];
void *_Block_copy(const void *arg);
void _Block_release(const void *arg);

static bool op_is_block_object(id obj) {
    if (!obj || !obj->isa) return false;
    void *isa = (void *)obj->isa;
    return isa == (void *)_NSConcreteMallocBlock ||
           isa == (void *)_NSConcreteStackBlock ||
           isa == (void *)_NSConcreteGlobalBlock;
}

void objc_setAssociatedObject(id object, const void *key, id value, objc_AssociationPolicy policy) {
    if (!object) return;

    id new_val = value;
    if (new_val) {
        if (op_assoc_is_copy(policy)) {
            if (op_is_block_object(new_val)) {
                new_val = (id)_Block_copy(new_val);
            } else {
                SEL sel_copy = sel_registerName("copy");
                if (new_val->isa && class_respondsToSelector(new_val->isa, sel_copy)) {
                    new_val = op_objc_send_id(new_val, sel_copy);
                } else {
                    new_val = objc_retain(new_val);
                }
            }
        } else if (op_assoc_is_retained(policy)) {
            new_val = objc_retain(new_val);
        }
    }

    op_assoc_entry_t **pp = &g_assoc_entries;
    while (*pp) {
        op_assoc_entry_t *e = *pp;
        if (e->object == object && e->key == key) {
            id old_val = e->value;
            bool old_ret = op_assoc_is_retained(e->policy);
            if (!new_val) {
                *pp = e->next;
                free(e);
            } else {
                e->value = new_val;
                e->policy = policy;
            }
            if (old_ret && old_val) objc_release(old_val);
            return;
        }
        pp = &e->next;
    }

    if (!new_val) return;
    op_assoc_entry_t *e = (op_assoc_entry_t *)calloc(1, sizeof(op_assoc_entry_t));
    if (!e) return;
    e->object = object;
    e->key = key;
    e->value = new_val;
    e->policy = policy;
    e->next = g_assoc_entries;
    g_assoc_entries = e;
}

id objc_getAssociatedObject(id object, const void *key) {
    if (!object) return nil;
    for (op_assoc_entry_t *e = g_assoc_entries; e != NULL; e = e->next) {
        if (e->object == object && e->key == key) {
            return e->value;
        }
    }
    return nil;
}

void objc_removeAssociatedObjects(id object) {
    if (!object) return;
    op_assoc_entry_t **pp = &g_assoc_entries;
    while (*pp) {
        op_assoc_entry_t *e = *pp;
        if (e->object == object) {
            *pp = e->next;
            id val = e->value;
            bool ret = op_assoc_is_retained(e->policy);
            free(e);
            if (ret && val) objc_release(val);
        } else {
            pp = &e->next;
        }
    }
}

/* Autorelease Pool */
static id *g_arp_stack = NULL;
static size_t g_arp_count = 0;
static size_t g_arp_cap = 0;

void *objc_autoreleasePoolPush(void) {
    return (void *)(uintptr_t)g_arp_count;
}

void objc_autoreleasePoolPop(void *pool) {
    size_t mark = (size_t)(uintptr_t)pool;
    while (g_arp_count > mark) {
        id obj = g_arp_stack[--g_arp_count];
        objc_release(obj);
    }
}

id objc_autorelease(id obj) {
    if (!obj) return nil;
    if (g_arp_count >= g_arp_cap) {
        size_t new_cap = g_arp_cap ? g_arp_cap * 2 : 128;
        id *grown = (id *)realloc(g_arp_stack, new_cap * sizeof(id));
        if (!grown) return obj;
        g_arp_stack = grown;
        g_arp_cap = new_cap;
    }
    g_arp_stack[g_arp_count++] = obj;
    return obj;
}

/* Core retain / release */
static bool op_is_immortal_object(id obj) {
    if (!obj || !obj->isa) return true;
    /* Global blocks are statically allocated and immortal. */
    if ((void *)obj->isa == (void *)_NSConcreteGlobalBlock) return true;
    if ((void *)obj->isa == (void *)_NSConcreteMallocBlock ||
        (void *)obj->isa == (void *)_NSConcreteStackBlock) {
        return false;
    }
    /* Classes (isa is a metaclass) and NSConstantString literals are immortal. */
    if (obj->isa->info & OP_CLS_META) return true;
    if (obj->isa->name &&
        (strcmp(obj->isa->name, "NSConstantString") == 0 ||
         strcmp(obj->isa->name, "NXConstantString") == 0)) {
        return true;
    }
    return false;
}

id objc_retain(id obj) {
    if (!obj) return nil;
    if (op_is_block_object(obj)) {
        if ((void *)obj->isa == (void *)_NSConcreteMallocBlock) {
            return (id)_Block_copy(obj);
        }
        return obj;
    }
    if (op_is_immortal_object(obj)) return obj;
    op_rc_entry_t *e = op_rc_find(obj);
    if (!e) {
        /* Object allocated outside class_createInstance (e.g. malloc): start tracking at rc=2 */
        op_rc_register(obj, 2);
        return obj;
    }
    if (!e->deallocating) {
        e->refcount++;
    }
    return obj;
}

void objc_release(id obj) {
    if (!obj) return;
    if (op_is_block_object(obj)) {
        _Block_release(obj);
        return;
    }
    if (op_is_immortal_object(obj)) return;
    op_rc_entry_t *e = op_rc_find(obj);
    if (!e) return;
    if (e->deallocating) return;
    e->refcount--;
    if (e->refcount <= 0) {
        e->deallocating = true;
        op_weak_zero_all_for_target(obj);
        SEL sel_dealloc = sel_registerName("dealloc");
        struct objc_method *m = op_lookup_method_chain(obj->isa, sel_dealloc, NULL);
        if (m && m->imp) {
            typedef void (*dealloc_fn_t)(id, SEL);
            ((dealloc_fn_t)(void *)m->imp)(obj, sel_dealloc);
        }
        /* If dealloc did not already call object_dispose, clean up now. */
        if (op_rc_find(obj) != NULL) {
            object_dispose(obj);
        }
    }
}

id objc_retainAutorelease(id obj) {
    return objc_autorelease(objc_retain(obj));
}

id objc_retainAutoreleasedReturnValue(id obj) {
    return objc_retain(obj);
}

id objc_autoreleaseReturnValue(id obj) {
    return objc_autorelease(obj);
}

id objc_retainAutoreleaseReturnValue(id obj) {
    return objc_autorelease(objc_retain(obj));
}

id objc_unsafeClaimAutoreleasedReturnValue(id obj) {
    return obj;
}

void objc_storeStrong(id *location, id obj) {
    if (!location) return;
    id prev = *location;
    if (prev == obj) return;
    obj = objc_retain(obj);
    *location = obj;
    objc_release(prev);
}

/* ============================================================================
 * 7. Blocks Runtime Support
 * ============================================================================ */

enum {
    OP_BLOCK_HAS_COPY_DISPOSE = (1 << 25),
    OP_BLOCK_IS_GLOBAL        = (1 << 28),
    OP_BLOCK_NEEDS_FREE       = (1 << 24),
    OP_BLOCK_REFCOUNT_MASK    = 0x0000ffff
};

struct op_block_descriptor_1 {
    unsigned long reserved;
    unsigned long size;
};

struct op_block_descriptor_2 {
    void (*copy)(void *dst, const void *src);
    void (*dispose)(const void *src);
};

struct op_block_layout {
    void *isa;
    int flags;
    int reserved;
    void (*invoke)(void *, ...);
    struct op_block_descriptor_1 *descriptor;
};

void *_NSConcreteStackBlock[32];
void *_NSConcreteGlobalBlock[32];
void *_NSConcreteMallocBlock[32];

void *_Block_copy(const void *arg) {
    if (!arg) return NULL;
    struct op_block_layout *aBlock = (struct op_block_layout *)arg;
    if ((aBlock->flags & OP_BLOCK_IS_GLOBAL) || aBlock->isa == (void *)_NSConcreteGlobalBlock) {
        return aBlock;
    }
    if (aBlock->flags & OP_BLOCK_NEEDS_FREE) {
        aBlock->flags += 2;
        return aBlock;
    }
    size_t size = aBlock->descriptor ? aBlock->descriptor->size : sizeof(struct op_block_layout);
    struct op_block_layout *result = (struct op_block_layout *)malloc(size);
    if (!result) return NULL;
    memcpy(result, aBlock, size);
    result->isa = _NSConcreteMallocBlock;
    result->flags &= ~(OP_BLOCK_REFCOUNT_MASK);
    result->flags |= OP_BLOCK_NEEDS_FREE | 2;
    if (aBlock->flags & OP_BLOCK_HAS_COPY_DISPOSE) {
        struct op_block_descriptor_2 *d2 =
            (struct op_block_descriptor_2 *)(aBlock->descriptor + 1);
        if (d2->copy) d2->copy(result, aBlock);
    }
    return result;
}

void _Block_release(const void *arg) {
    if (!arg) return;
    struct op_block_layout *aBlock = (struct op_block_layout *)arg;
    if ((aBlock->flags & OP_BLOCK_IS_GLOBAL) || aBlock->isa == (void *)_NSConcreteGlobalBlock) {
        return;
    }
    if (!(aBlock->flags & OP_BLOCK_NEEDS_FREE)) return;
    int rc = aBlock->flags & OP_BLOCK_REFCOUNT_MASK;
    if (rc > 2) {
        aBlock->flags -= 2;
        return;
    }
    size_t size = aBlock->descriptor ? (size_t)aBlock->descriptor->size : sizeof(struct op_block_layout);
    aBlock->flags &= ~(OP_BLOCK_NEEDS_FREE | OP_BLOCK_REFCOUNT_MASK);
    op_weak_zero_all_for_target((id)aBlock);
    if (aBlock->flags & OP_BLOCK_HAS_COPY_DISPOSE) {
        struct op_block_descriptor_2 *d2 =
            (struct op_block_descriptor_2 *)(aBlock->descriptor + 1);
        if (d2->dispose) d2->dispose(aBlock);
    }
    op_weak_unregister_range(aBlock, size);
    free(aBlock);
}

enum {
    OP_BLOCK_FIELD_IS_OBJECT = 3,
    OP_BLOCK_FIELD_IS_BLOCK  = 7,
    OP_BLOCK_FIELD_IS_BYREF  = 8,
    OP_BLOCK_FIELD_IS_WEAK   = 16,
    OP_BLOCK_BYREF_CALLER    = 128,
    OP_BLOCK_BYREF_HAS_COPY_DISPOSE = (1 << 25),
    OP_BLOCK_BYREF_NEEDS_FREE       = (1 << 24),
    OP_BLOCK_BYREF_REFCOUNT_MASK    = 0x0000ffff
};

struct op_block_byref {
    void *isa;
    struct op_block_byref *forwarding;
    int flags;
    unsigned int size;
};

struct op_block_byref_2 {
    void (*byref_keep)(struct op_block_byref *dst, struct op_block_byref *src);
    void (*byref_dispose)(struct op_block_byref *src);
};

static void *op_block_byref_copy(const void *arg) {
    if (!arg) return NULL;
    struct op_block_byref *src = (struct op_block_byref *)arg;
    /* Already migrated to the heap (either directly or via forwarding pointer). */
    if (src->forwarding && (src->forwarding->flags & OP_BLOCK_BYREF_NEEDS_FREE)) {
        struct op_block_byref *existing = src->forwarding;
        existing->flags += 2;
        return existing;
    }
    if (src->flags & OP_BLOCK_BYREF_NEEDS_FREE) {
        src->flags += 2;
        return src;
    }
    size_t sz = (src->size >= sizeof(struct op_block_byref))
        ? (size_t)src->size
        : sizeof(struct op_block_byref);
    struct op_block_byref *copy = (struct op_block_byref *)malloc(sz);
    if (!copy) return src;
    memcpy(copy, src, sz);
    copy->isa = NULL;
    copy->forwarding = copy;
    /* Initial refcount = 4: 2 for the stack frame's scope-exit dispose + 2 for this heap copy. */
    copy->flags = (src->flags & ~OP_BLOCK_BYREF_REFCOUNT_MASK) | OP_BLOCK_BYREF_NEEDS_FREE | 4;
    src->forwarding = copy;
    if (src->flags & OP_BLOCK_BYREF_HAS_COPY_DISPOSE) {
        struct op_block_byref_2 *byref2 = (struct op_block_byref_2 *)(copy + 1);
        if (byref2->byref_keep) {
            byref2->byref_keep(copy, src);
        }
    }
    return copy;
}

static void op_block_byref_release(const void *arg) {
    if (!arg) return;
    struct op_block_byref *byref = (struct op_block_byref *)arg;
    if (byref->forwarding) {
        byref = byref->forwarding;
    }
    if (!(byref->flags & OP_BLOCK_BYREF_NEEDS_FREE)) {
        /* Still stack-resident, never promoted to heap. */
        return;
    }
    int rc = byref->flags & OP_BLOCK_BYREF_REFCOUNT_MASK;
    if (rc > 2) {
        byref->flags -= 2;
        return;
    }
    size_t sz = (byref->size >= sizeof(struct op_block_byref))
        ? (size_t)byref->size
        : sizeof(struct op_block_byref);
    byref->flags &= ~(OP_BLOCK_BYREF_NEEDS_FREE | OP_BLOCK_BYREF_REFCOUNT_MASK);
    if (byref->flags & OP_BLOCK_BYREF_HAS_COPY_DISPOSE) {
        struct op_block_byref_2 *byref2 = (struct op_block_byref_2 *)(byref + 1);
        if (byref2->byref_dispose) {
            byref2->byref_dispose(byref);
        }
    }
    op_weak_unregister_range(byref, sz);
    free(byref);
}

void _Block_object_assign(void *destArg, const void *object, const int flags) {
    if (!destArg) return;
    int kind = flags & 0x0f;
    bool byref_caller = (flags & OP_BLOCK_BYREF_CALLER) != 0;
    if (kind == OP_BLOCK_FIELD_IS_OBJECT) {
        if (flags & OP_BLOCK_FIELD_IS_WEAK) {
            objc_initWeak((id *)destArg, (id)object);
        } else if (byref_caller) {
            *(id *)destArg = (id)object;
        } else {
            *(id *)destArg = objc_retain((id)object);
        }
    } else if (kind == OP_BLOCK_FIELD_IS_BLOCK) {
        if (byref_caller) {
            *(void **)destArg = (void *)object;
        } else {
            *(void **)destArg = _Block_copy(object);
        }
    } else if (kind == OP_BLOCK_FIELD_IS_BYREF) {
        *(void **)destArg = op_block_byref_copy(object);
    } else {
        *(const void **)destArg = object;
    }
}

void _Block_object_dispose(const void *object, const int flags) {
    int kind = flags & 0x0f;
    bool byref_caller = (flags & OP_BLOCK_BYREF_CALLER) != 0;
    if (kind == OP_BLOCK_FIELD_IS_OBJECT) {
        if (!byref_caller && !(flags & OP_BLOCK_FIELD_IS_WEAK)) {
            objc_release((id)object);
        }
    } else if (kind == OP_BLOCK_FIELD_IS_BLOCK) {
        if (!byref_caller) {
            _Block_release(object);
        }
    } else if (kind == OP_BLOCK_FIELD_IS_BYREF) {
        op_block_byref_release(object);
    }
}

id objc_retainBlock(id block) {
    return (id)_Block_copy(block);
}

/* ============================================================================
 * 8. Object Lifecycle, Reflection, Dynamic Classes & Protocols
 * ============================================================================ */

id class_createInstance(Class cls, size_t extraBytes) {
    if (!cls) return nil;
    size_t sz = (cls->instance_size > 0) ? (size_t)cls->instance_size : sizeof(struct objc_object);
    void *mem = calloc(1, sz + extraBytes);
    if (!mem) return nil;
    id obj = (id)mem;
    obj->isa = cls;
    op_rc_register(obj, 1);
    return obj;
}

id objc_constructInstance(Class cls, void *bytes) {
    if (!cls || !bytes) return nil;
    size_t sz = (cls->instance_size > 0) ? (size_t)cls->instance_size : sizeof(struct objc_object);
    memset(bytes, 0, sz);
    id obj = (id)bytes;
    obj->isa = cls;
    op_rc_register(obj, 1);
    return obj;
}

static void op_kvo_cleanup_for_object(id obj);

void *objc_destructInstance(id obj) {
    if (!obj) return NULL;
    op_kvo_cleanup_for_object(obj);
    op_weak_zero_all_for_target(obj);
    objc_removeAssociatedObjects(obj);
    op_rc_remove(obj);
    return (void *)obj;
}

id object_dispose(id obj) {
    if (!obj) return nil;
    objc_destructInstance(obj);
    free(obj);
    return nil;
}

const char *object_getClassName(id obj) {
    if (!obj || !obj->isa || !obj->isa->name) return "nil";
    return obj->isa->name;
}

Class object_getClass(id obj) {
    return obj ? obj->isa : Nil;
}

Class object_setClass(id obj, Class cls) {
    if (!obj) return Nil;
    Class prev = obj->isa;
    obj->isa = cls;
    return prev;
}

BOOL object_isClass(id obj) {
    if (!obj || !obj->isa) return NO;
    return (obj->isa->info & OP_CLS_META) ? YES : NO;
}

Class objc_getClass(const char *name) {
    op_bootstrap_builtin_classes();
    return op_find_class_raw(name);
}

Class objc_lookUpClass(const char *name) {
    return objc_getClass(name);
}

Class objc_lookup_class(const char *name) {
    return objc_getClass(name);
}

Class objc_getMetaClass(const char *name) {
    Class cls = objc_getClass(name);
    return cls ? cls->isa : Nil;
}

Class objc_getRequiredClass(const char *name) {
    return objc_getClass(name);
}

int objc_getClassList(Class *buffer, int bufferCount) {
    op_bootstrap_builtin_classes();
    int total = (int)g_class_count;
    if (!buffer || bufferCount <= 0) return total;
    int written = 0;
    for (int b = 0; b < OP_CLS_BUCKETS && written < bufferCount; b++) {
        for (op_class_node_t *n = g_class_buckets[b]; n != NULL && written < bufferCount; n = n->next) {
            buffer[written++] = n->cls;
        }
    }
    return total;
}

Class *objc_copyClassList(unsigned int *outCount) {
    op_bootstrap_builtin_classes();
    unsigned int total = (unsigned int)g_class_count;
    if (outCount) *outCount = total;
    Class *list = (Class *)calloc(total + 1, sizeof(Class));
    if (!list) return NULL;
    objc_getClassList(list, (int)total);
    return list;
}

Class objc_allocateClassPair(Class superclass, const char *name, size_t extraBytes) {
    op_bootstrap_builtin_classes();
    if (!name || op_find_class_raw(name) != Nil) return Nil;

    Class cls = (Class)calloc(1, sizeof(struct objc_class) + extraBytes);
    Class meta = (Class)calloc(1, sizeof(struct objc_class));
    if (!cls || !meta) {
        free(cls);
        free(meta);
        return Nil;
    }

    char *name_copy = op_strdup(name);
    cls->isa = meta;
    cls->super_class = superclass;
    cls->name = name_copy;
    cls->info = OP_CLS_CLASS | OP_CLS_ABI2 | OP_CLS_DYNAMIC | OP_CLS_RESOLVED;
    cls->instance_size = superclass ? superclass->instance_size : (long)sizeof(struct objc_object);
    cls->abi_version = 1;

    meta->name = name_copy;
    meta->info = OP_CLS_META | OP_CLS_ABI2 | OP_CLS_DYNAMIC | OP_CLS_RESOLVED;
    meta->instance_size = (long)sizeof(struct objc_class);
    meta->abi_version = 1;
    if (superclass && superclass->isa) {
        meta->super_class = superclass->isa;
        Class root_meta = superclass->isa;
        while (root_meta->super_class && (root_meta->super_class->info & OP_CLS_META)) {
            root_meta = root_meta->super_class;
        }
        meta->isa = root_meta;
    } else {
        meta->super_class = cls;
        meta->isa = meta;
    }
    return cls;
}

void objc_registerClassPair(Class cls) {
    if (!cls) return;
    if (cls->super_class) {
        cls->sibling_class = cls->super_class->subclass_list;
        cls->super_class->subclass_list = cls;
    }
    op_register_class_raw(cls);
    op_resolve_all_pending();
}

void objc_disposeClassPair(Class cls) {
    if (!cls || !(cls->info & OP_CLS_DYNAMIC)) return;
    free(cls->isa);
    free(cls);
}

const char *class_getName(Class cls) {
    return (cls && cls->name) ? cls->name : "nil";
}

BOOL class_isMetaClass(Class cls) {
    return (cls && (cls->info & OP_CLS_META)) ? YES : NO;
}

Class class_getSuperclass(Class cls) {
    return cls ? cls->super_class : Nil;
}

size_t class_getInstanceSize(Class cls) {
    return (cls && cls->instance_size > 0) ? (size_t)cls->instance_size : 0;
}

Ivar class_getInstanceVariable(Class cls, const char *name) {
    if (!cls || !name) return NULL;
    for (Class c = cls; c != Nil; c = c->super_class) {
        if (!c->ivars) continue;
        for (int32_t i = 0; i < c->ivars->count; i++) {
            if (c->ivars->list[i].name && strcmp(c->ivars->list[i].name, name) == 0) {
                return &c->ivars->list[i];
            }
        }
    }
    return NULL;
}

Ivar class_getClassVariable(Class cls, const char *name) {
    return (cls && cls->isa) ? class_getInstanceVariable(cls->isa, name) : NULL;
}

BOOL class_addIvar(Class cls, const char *name, size_t size, uint8_t alignment, const char *types) {
    if (!cls || !name || !(cls->info & OP_CLS_DYNAMIC)) return NO;
    size_t align = (alignment < 31) ? ((size_t)1u << alignment) : sizeof(void *);
    if (align < 1) align = 1;
    size_t offset = (size_t)cls->instance_size;
    offset = (offset + align - 1) & ~(align - 1);

    int32_t old_count = cls->ivars ? cls->ivars->count : 0;
    size_t list_bytes = sizeof(struct objc_ivar_list) + (size_t)old_count * sizeof(struct objc_ivar);
    struct objc_ivar_list *new_list = (struct objc_ivar_list *)realloc(cls->ivars, list_bytes);
    if (!new_list) return NO;
    new_list->count = old_count + 1;
    new_list->list[old_count].name = op_strdup(name);
    new_list->list[old_count].type = types ? op_strdup(types) : op_strdup("@");
    new_list->list[old_count].offset = (int32_t)offset;
    cls->ivars = new_list;
    cls->instance_size = (long)(offset + size);
    return YES;
}

Ivar *class_copyIvarList(Class cls, unsigned int *outCount) {
    if (!cls || !cls->ivars || cls->ivars->count <= 0) {
        if (outCount) *outCount = 0;
        return NULL;
    }
    unsigned int n = (unsigned int)cls->ivars->count;
    if (outCount) *outCount = n;
    Ivar *res = (Ivar *)calloc(n + 1, sizeof(Ivar));
    if (!res) return NULL;
    for (unsigned int i = 0; i < n; i++) {
        res[i] = &cls->ivars->list[i];
    }
    return res;
}

Method class_getInstanceMethod(Class cls, SEL name) {
    return op_lookup_method_chain(cls, name, NULL);
}

Method class_getClassMethod(Class cls, SEL name) {
    if (!cls) return NULL;
    return op_lookup_method_chain(cls->isa, name, NULL);
}

IMP class_getMethodImplementation(Class cls, SEL name) {
    Method m = class_getInstanceMethod(cls, name);
    return (m && m->imp) ? m->imp : (IMP)op_nil_imp;
}

BOOL class_respondsToSelector(Class cls, SEL sel) {
    return class_getInstanceMethod(cls, sel) != NULL ? YES : NO;
}

BOOL class_addMethod(Class cls, SEL name, IMP imp, const char *types) {
    if (!cls || !name || !imp) return NO;
    if (op_find_method_in_class_only(cls, name) != NULL) return NO;
    struct objc_method_list *ml = (struct objc_method_list *)calloc(1, sizeof(struct objc_method_list));
    if (!ml) return NO;
    ml->count = 1;
    ml->methods[0].name = op_intern_selector(op_sel_raw_name(name), types);
    ml->methods[0].types = types ? op_strdup(types) : NULL;
    ml->methods[0].imp = imp;
    op_prepend_method_list(cls, ml);
    return YES;
}

IMP class_replaceMethod(Class cls, SEL name, IMP imp, const char *types) {
    if (!cls || !name || !imp) return NULL;
    struct objc_method *existing = op_find_method_in_class_only(cls, name);
    if (existing) {
        IMP prev = existing->imp;
        existing->imp = imp;
        if (types) existing->types = op_strdup(types);
        return prev;
    }
    class_addMethod(cls, name, imp, types);
    return NULL;
}

Method *class_copyMethodList(Class cls, unsigned int *outCount) {
    if (!cls) {
        if (outCount) *outCount = 0;
        return NULL;
    }
    unsigned int total = 0;
    for (struct objc_method_list *ml = cls->methods; ml != NULL; ml = ml->next) {
        total += (unsigned int)ml->count;
    }
    if (outCount) *outCount = total;
    if (total == 0) return NULL;
    Method *res = (Method *)calloc(total + 1, sizeof(Method));
    if (!res) return NULL;
    unsigned int idx = 0;
    for (struct objc_method_list *ml = cls->methods; ml != NULL; ml = ml->next) {
        for (int32_t i = 0; i < ml->count; i++) {
            res[idx++] = &ml->methods[i];
        }
    }
    return res;
}

id object_getIvar(id obj, Ivar ivar) {
    if (!obj || !ivar) return nil;
    return *(id *)((uint8_t *)obj + ivar->offset);
}

void object_setIvar(id obj, Ivar ivar, id value) {
    if (!obj || !ivar) return;
    *(id *)((uint8_t *)obj + ivar->offset) = value;
}

SEL method_getName(Method m) { return m ? m->name : NULL; }
IMP method_getImplementation(Method m) { return m ? m->imp : NULL; }
const char *method_getTypeEncoding(Method m) { return m ? m->types : NULL; }

IMP method_setImplementation(Method m, IMP imp) {
    if (!m) return NULL;
    IMP prev = m->imp;
    m->imp = imp;
    return prev;
}

void method_exchangeImplementations(Method m1, Method m2) {
    if (!m1 || !m2) return;
    IMP tmp = m1->imp;
    m1->imp = m2->imp;
    m2->imp = tmp;
}

const char *ivar_getName(Ivar v) { return v ? v->name : NULL; }
const char *ivar_getTypeEncoding(Ivar v) { return v ? v->type : NULL; }
ptrdiff_t ivar_getOffset(Ivar v) { return v ? (ptrdiff_t)v->offset : 0; }

/* Protocols */
Protocol *objc_getProtocol(const char *name) {
    if (!name) return NULL;
    for (op_protocol_node_t *n = g_protocols; n != NULL; n = n->next) {
        if (n->proto && n->proto->name && strcmp(n->proto->name, name) == 0) {
            return n->proto;
        }
    }
    return NULL;
}

Protocol *objc_allocateProtocol(const char *name) {
    if (!name || objc_getProtocol(name) != NULL) return NULL;
    Protocol *p = (Protocol *)calloc(1, sizeof(struct objc_protocol));
    if (!p) return NULL;
    p->name = op_strdup(name);
    return p;
}

void objc_registerProtocol(Protocol *proto) {
    op_register_protocol_internal(proto);
}

const char *protocol_getName(Protocol *proto) {
    return (proto && proto->name) ? proto->name : "";
}

BOOL protocol_isEqual(Protocol *proto, Protocol *other) {
    if (proto == other) return YES;
    if (!proto || !other || !proto->name || !other->name) return NO;
    return strcmp(proto->name, other->name) == 0 ? YES : NO;
}

BOOL protocol_conformsToProtocol(Protocol *proto, Protocol *other) {
    if (!proto || !other) return NO;
    if (protocol_isEqual(proto, other)) return YES;
    for (struct objc_protocol_list *pl = proto->protocol_list; pl != NULL; pl = pl->next) {
        for (int32_t i = 0; i < pl->count; i++) {
            if (protocol_conformsToProtocol(pl->list[i], other)) {
                return YES;
            }
        }
    }
    return NO;
}

BOOL class_addProtocol(Class cls, Protocol *protocol) {
    if (!cls || !protocol) return NO;
    if (class_conformsToProtocol(cls, protocol)) return NO;
    struct objc_protocol_list *pl = (struct objc_protocol_list *)calloc(1, sizeof(struct objc_protocol_list));
    if (!pl) return NO;
    pl->count = 1;
    pl->list[0] = protocol;
    op_prepend_protocol_list(cls, pl);
    return YES;
}

BOOL class_conformsToProtocol(Class cls, Protocol *protocol) {
    if (!cls || !protocol) return NO;
    for (Class c = cls; c != Nil; c = c->super_class) {
        for (struct objc_protocol_list *pl = c->protocols; pl != NULL; pl = pl->next) {
            for (int32_t i = 0; i < pl->count; i++) {
                if (protocol_conformsToProtocol(pl->list[i], protocol)) {
                    return YES;
                }
            }
        }
    }
    return NO;
}

Protocol **class_copyProtocolList(Class cls, unsigned int *outCount) {
    if (!cls) {
        if (outCount) *outCount = 0;
        return NULL;
    }
    unsigned int total = 0;
    for (struct objc_protocol_list *pl = cls->protocols; pl != NULL; pl = pl->next) {
        total += (unsigned int)pl->count;
    }
    if (outCount) *outCount = total;
    if (total == 0) return NULL;
    Protocol **res = (Protocol **)calloc(total + 1, sizeof(Protocol *));
    if (!res) return NULL;
    unsigned int idx = 0;
    for (struct objc_protocol_list *pl = cls->protocols; pl != NULL; pl = pl->next) {
        for (int32_t i = 0; i < pl->count; i++) {
            res[idx++] = pl->list[i];
        }
    }
    return res;
}

/* Fast enumeration */
static void (*g_enum_mutation_handler)(id) = NULL;

void objc_setEnumerationMutationHandler(void (*handler)(id)) {
    g_enum_mutation_handler = handler;
}

void objc_enumerationMutation(id obj) {
    if (g_enum_mutation_handler) {
        g_enum_mutation_handler(obj);
    }
    abort();
}

/* ============================================================================
 * 8b. Exceptions
 *
 * Under the GNUstep 1.9 wasm ABI built with `-fno-exceptions`, Clang lowers
 * `@throw e` to `call objc_exception_throw; unreachable` and emits no unwinder,
 * landing pad, or catch handler (verified against Clang 21 wasm32 IR: only
 * `objc_exception_throw` plus ARC helpers appear as undefined symbols; the
 * instruction after the call is `unreachable`). The runtime entry is therefore
 * noreturn. It routes the thrown object to the installed uncaught-exception
 * handler, defaulting to abort. A `@catch` transfer of control is possible only
 * when the handler itself resumes execution (e.g. via longjmp): the handler is
 * invoked with the thrown object before the abort, which is the only hook the
 * public ABI offers for exception propagation.
 * ============================================================================ */

static void op_default_uncaught_exception_handler(id exception) {
    (void)exception;
    abort();
}

static objc_uncaught_exception_handler g_uncaught_exception_handler =
    op_default_uncaught_exception_handler;

objc_uncaught_exception_handler objc_setUncaughtExceptionHandler(
    objc_uncaught_exception_handler handler
) {
    objc_uncaught_exception_handler prev = g_uncaught_exception_handler;
    g_uncaught_exception_handler = handler ? handler : op_default_uncaught_exception_handler;
    return prev;
}

void objc_exception_throw(id exception) {
    objc_uncaught_exception_handler handler = g_uncaught_exception_handler;
    if (handler) {
        handler(exception);
    }
    /* A handler that returns is a contract violation: @throw never returns. */
    abort();
}

/* ============================================================================
 * 9. Built-in NSConstantString / NXConstantString Support
 * ============================================================================ */

static const char *op_cstr_utf8(id self, SEL _cmd) {
    (void)_cmd;
    struct op_constant_string *s = (struct op_constant_string *)self;
    return (s && s->c_string) ? s->c_string : "";
}

static NSUInteger op_cstr_length(id self, SEL _cmd) {
    (void)_cmd;
    struct op_constant_string *s = (struct op_constant_string *)self;
    return s ? (NSUInteger)s->length : 0;
}

static BOOL op_cstr_isEqual(id self, SEL _cmd, id other) {
    (void)_cmd;
    if (self == other) return YES;
    if (!self || !other) return NO;
    size_t l1 = 0, l2 = 0;
    const char *s1 = op_objc_constant_string_utf8(self, &l1);
    const char *s2 = op_objc_constant_string_utf8(other, &l2);
    if (!s1 || !s2 || l1 != l2) return NO;
    return memcmp(s1, s2, l1) == 0 ? YES : NO;
}

static NSUInteger op_cstr_hash(id self, SEL _cmd) {
    (void)_cmd;
    struct op_constant_string *s = (struct op_constant_string *)self;
    return s ? (NSUInteger)op_hash_str(s->c_string) : 0;
}

static id op_cstr_copy(id self, SEL _cmd) {
    (void)_cmd;
    return objc_retain(self);
}

static struct objc_class g_ns_constant_string_meta = {
    &g_ns_constant_string_meta,
    NULL,
    "NSConstantString",
    0,
    OP_CLS_META | OP_CLS_ABI2 | OP_CLS_RESOLVED | OP_CLS_LOADED | OP_CLS_INITIALIZED,
    (long)sizeof(struct objc_class),
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    1, NULL, NULL, 0, 0
};

/* Exported symbol referenced by Clang gnustep-1.9 `@"..."` string literals */
struct objc_class _OBJC_CLASS_NSConstantString = {
    &g_ns_constant_string_meta,
    NULL,
    "NSConstantString",
    0,
    OP_CLS_CLASS | OP_CLS_ABI2 | OP_CLS_RESOLVED | OP_CLS_LOADED | OP_CLS_INITIALIZED,
    (long)sizeof(struct op_constant_string),
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    1, NULL, NULL, 0, 0
};

typedef struct op_cstr_entry {
    struct op_constant_string str;
    struct op_cstr_entry *next;
} op_cstr_entry_t;

#define OP_CSTR_BUCKETS 128
static op_cstr_entry_t *g_cstr_buckets[OP_CSTR_BUCKETS];

static struct op_constant_string *op_intern_constant_string(const char *utf8) {
    if (!utf8) return NULL;
    op_bootstrap_builtin_classes();
    size_t len = strlen(utf8);
    uint32_t idx = op_hash_str(utf8) & (OP_CSTR_BUCKETS - 1);
    for (op_cstr_entry_t *e = g_cstr_buckets[idx]; e != NULL; e = e->next) {
        if (e->str.length == (uint32_t)len &&
            e->str.c_string &&
            strcmp(e->str.c_string, utf8) == 0) {
            return &e->str;
        }
    }
    op_cstr_entry_t *entry = (op_cstr_entry_t *)calloc(1, sizeof(op_cstr_entry_t));
    if (!entry) return NULL;
    char *dup = op_strdup(utf8);
    if (!dup) {
        free(entry);
        return NULL;
    }
    entry->str.isa = &_OBJC_CLASS_NSConstantString;
    entry->str.c_string = dup;
    entry->str.length = (uint32_t)len;
    entry->next = g_cstr_buckets[idx];
    g_cstr_buckets[idx] = entry;
    return &entry->str;
}

static void op_bootstrap_builtin_classes(void) {
    if (g_builtins_bootstrapped) return;
    g_builtins_bootstrapped = 1;

    g_ns_constant_string_meta.super_class = &_OBJC_CLASS_NSConstantString;
    op_register_class_raw(&_OBJC_CLASS_NSConstantString);

    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("UTF8String"), (IMP)(void *)op_cstr_utf8, "r*@:");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("cString"), (IMP)(void *)op_cstr_utf8, "r*@:");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("length"), (IMP)(void *)op_cstr_length, "I@:");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("isEqual:"), (IMP)(void *)op_cstr_isEqual, "c@:@");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("isEqualToString:"), (IMP)(void *)op_cstr_isEqual, "c@:@");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("hash"), (IMP)(void *)op_cstr_hash, "I@:");
    class_addMethod(&_OBJC_CLASS_NSConstantString, sel_registerName("copy"), (IMP)(void *)op_cstr_copy, "@@:");
}

const char *op_objc_constant_string_utf8(id obj, size_t *out_len) {
    if (!obj || !obj->isa) return NULL;
    if (obj->isa == &_OBJC_CLASS_NSConstantString ||
        (obj->isa->name &&
         (strcmp(obj->isa->name, "NSConstantString") == 0 ||
          strcmp(obj->isa->name, "NXConstantString") == 0))) {
        struct op_constant_string *s = (struct op_constant_string *)obj;
        if (out_len) *out_len = (size_t)s->length;
        return s->c_string;
    }
    return NULL;
}

/* ============================================================================
 * 10. Swift <-> ObjC Facade API
 * ============================================================================ */

static id op_swift_alloc(id self, SEL _cmd) {
    (void)_cmd;
    return class_createInstance((Class)self, 0);
}

static id op_swift_init(id self, SEL _cmd) {
    (void)_cmd;
    return self;
}

Class op_objc_register_swift_class(const char *name, const char *super_name, size_t extra_bytes) {
    op_bootstrap_builtin_classes();
    if (!name || name[0] == '\0') return Nil;

    Class existing = op_find_class_raw(name);
    if (existing) return existing;

    Class super_cls = Nil;
    if (super_name && super_name[0] != '\0') {
        super_cls = op_find_class_raw(super_name);
    }

    Class cls = objc_allocateClassPair(super_cls, name, extra_bytes);
    if (!cls) return Nil;

    /* Add `_swift` opaque peer pointer ivar if not inherited from superclass. */
    if (!class_getInstanceVariable(cls, "_swift")) {
        uint8_t ptr_align = (sizeof(void *) == 8) ? 3 : 2;
        class_addIvar(cls, "_swift", sizeof(void *), ptr_align, "^v");
    }

    /* Default alloc / init so ObjC subclasses can allocate Swift-backed peer classes. */
    if (!super_cls) {
        class_addMethod(cls->isa, sel_registerName("alloc"), (IMP)op_swift_alloc, "@@:");
        class_addMethod(cls, sel_registerName("init"), (IMP)op_swift_init, "@@:");
    }

    objc_registerClassPair(cls);
    return cls;
}

bool op_objc_add_method(Class cls, const char *sel_name, const char *types, IMP imp, bool is_class_method) {
    if (!cls || !sel_name || !imp) return false;
    Class target = is_class_method ? cls->isa : cls;
    if (!target) return false;
    SEL sel = sel_registerTypedName_np(sel_name, types);
    class_replaceMethod(target, sel, imp, types);
    return true;
}

IMP op_objc_dispatch_super(id receiver, Class current_cls, SEL sel) {
    if (!receiver || !current_cls || !current_cls->super_class || !sel) {
        return NULL;
    }
    struct objc_super sup;
    sup.receiver = receiver;
    sup.super_class = current_cls->super_class;
    IMP imp = objc_msg_lookup_super(&sup, sel);
    return (imp == (IMP)op_nil_imp) ? NULL : imp;
}

void op_objc_set_swift_peer(id obj, void *swift_ptr) {
    if (!obj || !obj->isa) return;
    Ivar iv = class_getInstanceVariable(obj->isa, "_swift");
    if (!iv) return;
    *(void **)((uint8_t *)obj + iv->offset) = swift_ptr;
}

void *op_objc_get_swift_peer(id obj) {
    if (!obj || !obj->isa) return NULL;
    Ivar iv = class_getInstanceVariable(obj->isa, "_swift");
    if (!iv) return NULL;
    return *(void **)((uint8_t *)obj + iv->offset);
}

/* ============================================================================
 * 11. Key-Value Observing (KVO)
 * ============================================================================ */

typedef struct op_kvo_entry {
    id object;
    id observer;
    char *keypath;
    op_objc_kvo_callback_t callback;
    void *context;
    struct op_kvo_entry *next;
} op_kvo_entry_t;

static op_kvo_entry_t *g_kvo_entries = NULL;

static void op_kvo_cleanup_for_object(id obj) {
    if (!obj) return;
    op_kvo_entry_t **pp = &g_kvo_entries;
    while (*pp) {
        op_kvo_entry_t *e = *pp;
        if (e->object == obj || e->observer == obj) {
            *pp = e->next;
            free(e->keypath);
            free(e);
        } else {
            pp = &e->next;
        }
    }
}

bool op_objc_add_observer(
    id object,
    id observer,
    const char *keypath,
    op_objc_kvo_callback_t callback,
    void *context
) {
    if (!object || !observer || !keypath || keypath[0] == '\0') {
        return false;
    }
    op_kvo_entry_t *entry = (op_kvo_entry_t *)calloc(1, sizeof(op_kvo_entry_t));
    if (!entry) return false;
    entry->object = object;
    entry->observer = observer;
    entry->keypath = op_strdup(keypath);
    if (!entry->keypath) {
        free(entry);
        return false;
    }
    entry->callback = callback;
    entry->context = context;
    entry->next = g_kvo_entries;
    g_kvo_entries = entry;
    return true;
}

bool op_objc_remove_observer(id object, id observer, const char *keypath) {
    if (!object || !observer) return false;
    bool removed = false;
    op_kvo_entry_t **pp = &g_kvo_entries;
    while (*pp) {
        op_kvo_entry_t *e = *pp;
        bool matches_key = (!keypath) || (e->keypath && strcmp(e->keypath, keypath) == 0);
        if (e->object == object && e->observer == observer && matches_key) {
            *pp = e->next;
            free(e->keypath);
            free(e);
            removed = true;
            if (keypath) break;
        } else {
            pp = &e->next;
        }
    }
    return removed;
}

static bool op_kvo_entry_exists(
    id object,
    id observer,
    const char *keypath,
    op_objc_kvo_callback_t callback,
    void *context
) {
    for (op_kvo_entry_t *e = g_kvo_entries; e != NULL; e = e->next) {
        if (e->object == object &&
            e->observer == observer &&
            e->callback == callback &&
            e->context == context &&
            e->keypath &&
            strcmp(e->keypath, keypath) == 0) {
            return true;
        }
    }
    return false;
}

void op_objc_notify_keypath(id object, const char *keypath, id old_value, id new_value) {
    if (!object || !keypath || keypath[0] == '\0') return;
    op_bootstrap_builtin_classes();
    /* Snapshot matching entries before firing so callbacks may safely add/remove observers. */
    size_t count = 0;
    for (op_kvo_entry_t *e = g_kvo_entries; e != NULL; e = e->next) {
        if (e->object == object && e->keypath && strcmp(e->keypath, keypath) == 0) {
            count++;
        }
    }
    if (count == 0) return;
    typedef struct {
        id observer;
        op_objc_kvo_callback_t callback;
        void *context;
    } op_kvo_snap_t;
    op_kvo_snap_t *snaps = (op_kvo_snap_t *)calloc(count, sizeof(op_kvo_snap_t));
    if (!snaps) return;
    objc_retain(object);
    size_t idx = 0;
    for (op_kvo_entry_t *e = g_kvo_entries; e != NULL && idx < count; e = e->next) {
        if (e->object == object && e->keypath && strcmp(e->keypath, keypath) == 0) {
            snaps[idx].observer = objc_retain(e->observer);
            snaps[idx].callback = e->callback;
            snaps[idx].context = e->context;
            idx++;
        }
    }
    struct op_constant_string *key_str = op_intern_constant_string(keypath);
    const char *stable_key = key_str ? key_str->c_string : keypath;

    for (size_t i = 0; i < idx; i++) {
        if (!op_kvo_entry_exists(object, snaps[i].observer, stable_key, snaps[i].callback, snaps[i].context)) {
            continue;
        }
        if (snaps[i].callback) {
            snaps[i].callback(snaps[i].observer, object, stable_key, old_value, new_value, snaps[i].context);
        } else if (snaps[i].observer && snaps[i].observer->isa) {
            SEL sel_obs = sel_registerName("observeValueForKeyPath:ofObject:change:context:");
            id obs = snaps[i].observer;
            struct objc_method *m = op_resolve_and_forward(&obs, sel_obs, NULL);
            if (m && m->imp && m->imp != (IMP)op_nil_imp) {
                typedef void (*kvo_imp_t)(id, SEL, id, id, id, void *);
                ((kvo_imp_t)(void *)m->imp)(obs, sel_obs, (id)key_str, object, new_value, snaps[i].context);
            }
        }
    }
    for (size_t i = 0; i < idx; i++) {
        objc_release(snaps[i].observer);
    }
    objc_release(object);
    free(snaps);
}

#if defined(__GNUC__)
#pragma GCC visibility pop
#endif
