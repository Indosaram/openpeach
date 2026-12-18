/*
 * Minimal ICU 76 common-data stub for wasm32 builds (Phase A SwiftWasm shrink).
 *
 * SwiftWasm 6.4's `lib_FoundationICU.a` embeds a ~34 MB `icu_packaged_data.cpp.obj`
 * defining `icudt76_dat`. Providing the standard 32-byte empty ICU `CmnD` header
 * (matching upstream ICU `source/stubdata/stubdata.cpp`) before `-l_FoundationICU`
 * lets `wasm-ld` skip the 34 MB data object while keeping full Foundation/SwiftUI
 * runtime compatibility.
 *
 * Define `-DOPENPEACH_FULL_ICU_DATA` to opt back into the full embedded ICU table.
 */
#if defined(__wasm__) && !defined(OPENPEACH_FULL_ICU_DATA)

#include <stdint.h>

typedef struct {
    uint16_t headerSize;
    uint8_t magic1;
    uint8_t magic2;
    uint16_t size;
    uint16_t reservedWord;
    uint8_t isBigEndian;
    uint8_t charsetFamily;
    uint8_t sizeofUChar;
    uint8_t reservedByte;
    uint8_t dataFormat[4];
    uint8_t formatVersion[4];
    uint8_t dataVersion[4];
    uint32_t count;
    uint32_t pad;
} OpenPeachICUStubData;

__attribute__((aligned(16)))
const OpenPeachICUStubData icudt76_dat = {
    24,
    0xda,
    0x27,
    20,
    0,
    0, /* little-endian */
    0, /* ASCII */
    2, /* sizeof(UChar) */
    0,
    { 0x43, 0x6d, 0x6e, 0x44 }, /* "CmnD" */
    { 1, 0, 0, 0 },
    { 0, 0, 0, 0 },
    0,
    0
};

#endif
