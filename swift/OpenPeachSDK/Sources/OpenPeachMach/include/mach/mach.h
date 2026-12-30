#ifndef OPENPEACH_MACH_H
#define OPENPEACH_MACH_H

// The part of Mach that asks how much memory a task uses. WebAssembly has no tasks, so `task_info` fails
// the way it does for a port that names none. The struct has the fields that are commonly read, not
// Apple's layout: nothing ever fills it.

#include <stdint.h>

typedef int integer_t;
typedef unsigned int natural_t;
typedef int kern_return_t;
typedef natural_t mach_port_t;
typedef mach_port_t task_t;
typedef natural_t task_flavor_t;
typedef natural_t mach_msg_type_number_t;
typedef integer_t *task_info_t;
typedef uint64_t mach_vm_size_t;

#define KERN_SUCCESS 0
#define KERN_INVALID_ARGUMENT 4
#define MACH_PORT_NULL 0
#define TASK_VM_INFO 22
#define MACH_TASK_BASIC_INFO 20

typedef struct task_vm_info {
    mach_vm_size_t virtual_size;
    mach_vm_size_t resident_size;
    mach_vm_size_t resident_size_peak;
    mach_vm_size_t phys_footprint;
    int64_t ledger_phys_footprint_peak;
} task_vm_info_data_t;

typedef struct mach_task_basic_info {
    mach_vm_size_t virtual_size;
    mach_vm_size_t resident_size;
    mach_vm_size_t resident_size_max;
} mach_task_basic_info_data_t;

/// Names no task.
extern mach_port_t mach_task_self_;
#define mach_task_self() mach_task_self_

static inline kern_return_t task_info(
    task_t target_task, task_flavor_t flavor, task_info_t info_out, mach_msg_type_number_t *info_count) {
    (void)target_task, (void)flavor, (void)info_out, (void)info_count;
    return KERN_INVALID_ARGUMENT;
}

#endif
