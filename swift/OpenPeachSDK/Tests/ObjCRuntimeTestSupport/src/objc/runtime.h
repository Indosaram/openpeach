#ifndef OPENPEACH_OBJC_RUNTIME_H
#define OPENPEACH_OBJC_RUNTIME_H

#include <objc/objc.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct objc_method *Method;
typedef struct objc_ivar *Ivar;
typedef struct objc_category *Category;
typedef struct objc_property *objc_property_t;

#ifdef __OBJC__
@class Protocol;
#else
typedef struct objc_protocol Protocol;
#endif

#if defined(__has_feature)
#if __has_feature(objc_arc)
#define OP_OBJC_UNSAFE_UNRETAINED __unsafe_unretained
#else
#define OP_OBJC_UNSAFE_UNRETAINED
#endif
#else
#define OP_OBJC_UNSAFE_UNRETAINED
#endif

struct objc_method_description {
    SEL name;
    const char *types;
};

typedef uintptr_t objc_AssociationPolicy;
enum {
    OBJC_ASSOCIATION_ASSIGN = 0,
    OBJC_ASSOCIATION_RETAIN_NONATOMIC = 1,
    OBJC_ASSOCIATION_COPY_NONATOMIC = 3,
    OBJC_ASSOCIATION_RETAIN = 01401,
    OBJC_ASSOCIATION_COPY = 01403
};

/* Class lookup and registration */
Class objc_getClass(const char *name);
Class objc_lookUpClass(const char *name);
Class objc_lookup_class(const char *name);
Class objc_getMetaClass(const char *name);
Class objc_getRequiredClass(const char *name);
int objc_getClassList(Class *buffer, int bufferCount);
Class *objc_copyClassList(unsigned int *outCount);

Class objc_allocateClassPair(Class superclass, const char *name, size_t extraBytes);
void objc_registerClassPair(Class cls);
void objc_disposeClassPair(Class cls);

/* Class introspection and mutation */
const char *class_getName(Class cls);
BOOL class_isMetaClass(Class cls);
Class class_getSuperclass(Class cls);
size_t class_getInstanceSize(Class cls);

Ivar class_getInstanceVariable(Class cls, const char *name);
Ivar class_getClassVariable(Class cls, const char *name);
BOOL class_addIvar(Class cls, const char *name, size_t size, uint8_t alignment, const char *types);
Ivar *class_copyIvarList(Class cls, unsigned int *outCount);

Method class_getInstanceMethod(Class cls, SEL name);
Method class_getClassMethod(Class cls, SEL name);
IMP class_getMethodImplementation(Class cls, SEL name);
BOOL class_respondsToSelector(Class cls, SEL sel);
BOOL class_addMethod(Class cls, SEL name, IMP imp, const char *types);
IMP class_replaceMethod(Class cls, SEL name, IMP imp, const char *types);
Method *class_copyMethodList(Class cls, unsigned int *outCount);

BOOL class_addProtocol(Class cls, Protocol *protocol);
BOOL class_conformsToProtocol(Class cls, Protocol *protocol);
Protocol * OP_OBJC_UNSAFE_UNRETAINED *class_copyProtocolList(Class cls, unsigned int *outCount);

id class_createInstance(Class cls, size_t extraBytes);
id objc_constructInstance(Class cls, void *bytes);
void *objc_destructInstance(id obj);
id object_dispose(id obj);
id object_getIvar(id obj, Ivar ivar);
void object_setIvar(id obj, Ivar ivar, id value);

/* Method & Ivar introspection */
SEL method_getName(Method m);
IMP method_getImplementation(Method m);
const char *method_getTypeEncoding(Method m);
IMP method_setImplementation(Method m, IMP imp);
void method_exchangeImplementations(Method m1, Method m2);

const char *ivar_getName(Ivar v);
const char *ivar_getTypeEncoding(Ivar v);
ptrdiff_t ivar_getOffset(Ivar v);

/* Protocol runtime */
Protocol *objc_getProtocol(const char *name);
Protocol *objc_allocateProtocol(const char *name);
void objc_registerProtocol(Protocol *proto);
const char *protocol_getName(Protocol *proto);
BOOL protocol_isEqual(Protocol *proto, Protocol *other);
BOOL protocol_conformsToProtocol(Protocol *proto, Protocol *other);

/* Associated objects */
void objc_setAssociatedObject(id object, const void *key, id value, objc_AssociationPolicy policy);
id objc_getAssociatedObject(id object, const void *key);
void objc_removeAssociatedObjects(id object);

/* ARC & memory management entry points */
id objc_retain(id obj);
void objc_release(id obj);
id objc_autorelease(id obj);
id objc_retainAutorelease(id obj);
id objc_retainAutoreleasedReturnValue(id obj);
id objc_autoreleaseReturnValue(id obj);
id objc_retainAutoreleaseReturnValue(id obj);
id objc_unsafeClaimAutoreleasedReturnValue(id obj);
void objc_storeStrong(id OP_OBJC_UNSAFE_UNRETAINED *location, id obj);
id objc_retainBlock(id block);

void *objc_autoreleasePoolPush(void);
void objc_autoreleasePoolPop(void *pool);

/* Zeroing weak references */
id objc_initWeak(id OP_OBJC_UNSAFE_UNRETAINED *location, id val);
id objc_storeWeak(id OP_OBJC_UNSAFE_UNRETAINED *location, id val);
id objc_loadWeakRetained(id OP_OBJC_UNSAFE_UNRETAINED *location);
id objc_loadWeak(id OP_OBJC_UNSAFE_UNRETAINED *location);
void objc_destroyWeak(id OP_OBJC_UNSAFE_UNRETAINED *location);
void objc_copyWeak(id OP_OBJC_UNSAFE_UNRETAINED *to, id OP_OBJC_UNSAFE_UNRETAINED *from);
void objc_moveWeak(id OP_OBJC_UNSAFE_UNRETAINED *to, id OP_OBJC_UNSAFE_UNRETAINED *from);

/* Fast enumeration */
void objc_enumerationMutation(id obj);
void objc_setEnumerationMutationHandler(void (*handler)(id));

/*
 * Exceptions. Under the GNUstep 1.9 wasm ABI compiled with `-fno-exceptions`,
 * Clang lowers `@throw e` to `call objc_exception_throw; unreachable`: no
 * unwinder, landing pad, or catch handler is emitted. `objc_exception_throw`
 * is therefore a noreturn entry point; it routes the thrown object to the
 * installed uncaught-exception handler (default: abort). An `@catch` transfer
 * of control is only possible if that handler resumes execution itself (e.g.
 * via longjmp), since the compiler provides no catch mechanism to resume into.
 */
typedef void (*objc_uncaught_exception_handler)(id exception);
void objc_exception_throw(id exception) __attribute__((noreturn));
objc_uncaught_exception_handler objc_setUncaughtExceptionHandler(objc_uncaught_exception_handler handler);

/* GNUstep 1.9 module loader */
struct objc_module_abi_8;
void __objc_exec_class(struct objc_module_abi_8 *module);

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_OBJC_RUNTIME_H */
