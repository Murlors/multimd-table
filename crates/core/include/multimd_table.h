#ifndef MULTIMD_TABLE_CORE_H
#define MULTIMD_TABLE_CORE_H
#include <stddef.h>
#include <stdint.h>

/* Internal C ABI with no stability guarantee. Inputs are borrowed for the duration of the call only.
 * Input lengths are counted in UTF-16 code units; outputs are UTF-8 JSON with lone surrogates escaped as \uXXXX.
 * Returned pointers and lengths remain valid until mm_result_free; callers must not free internal buffers directly.
 */
typedef struct MmBuffer MmBuffer;
MmBuffer *mm_parse_json(const uint16_t *source, size_t length, uint32_t flags);
const uint8_t *mm_result_ptr(const MmBuffer *buffer);
size_t mm_result_len(const MmBuffer *buffer);
void mm_result_free(MmBuffer *buffer);
#endif
