#ifndef OP_OBJCRUNTIME_TEST_FIXTURE_H
#define OP_OBJCRUNTIME_TEST_FIXTURE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

int32_t op_fixture_shared_class_table(void);
int32_t op_fixture_category_callable(void);
int32_t op_fixture_block_store_call(void);
int32_t op_fixture_weak_nils_on_dealloc(void);
int32_t op_fixture_swizzle_takes_effect(void);
int32_t op_fixture_category_on_nil_class_clean(void);

int32_t op_fixture_throw_reaches_handler(void);

int32_t op_fixture_scale_mixed_class_registration(void);
int32_t op_fixture_scale_categories(void);
int32_t op_fixture_scale_blocks(void);
int32_t op_fixture_scale_weak_refs(void);

#ifdef __cplusplus
}
#endif

#endif
