#ifndef OPENPEACH_OBJC_MESSAGE_H
#define OPENPEACH_OBJC_MESSAGE_H

#include <objc/objc.h>

#ifdef __cplusplus
extern "C" {
#endif

/* GNUstep 1.9 ABI lookup entry points */
IMP objc_msg_lookup(id receiver, SEL op);
IMP objc_msg_lookup_super(struct objc_super *super_ctx, SEL op);
struct objc_slot *objc_msg_lookup_sender(id *receiver, SEL op, id sender);
struct objc_slot *objc_slot_lookup_super(struct objc_super *super_ctx, SEL op);

/* Nil-safe typed dispatch helpers (avoid Wasm call_indirect signature traps on nil receivers) */
void op_objc_send_void(id receiver, SEL op);
id op_objc_send_id(id receiver, SEL op);
id op_objc_send_id_id(id receiver, SEL op, id arg0);
void op_objc_send_void_id(id receiver, SEL op, id arg0);
int32_t op_objc_send_i32(id receiver, SEL op);
double op_objc_send_f64(id receiver, SEL op);
void op_objc_send_void_4f64(id receiver, SEL op, double a, double b, double c, double d);

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_OBJC_MESSAGE_H */
