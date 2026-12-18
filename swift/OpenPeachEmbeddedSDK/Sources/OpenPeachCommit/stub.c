#include "op_commit.h"

int32_t op_embedded_commit_abi_version(void) {
    return (OP_COMMIT_VERSION_MAJOR << 16) | OP_COMMIT_VERSION_MINOR;
}
