/**
 * Generates the C program that hosts a native library for a SwiftWasm app.
 *
 * The program links the library, reads call frames on stdin and answers on stdout, one frame per
 * 8-byte length prefix. Its main thread stands in for the app's: it runs every call, and while a
 * call is running it hands callbacks to the app and waits for them to return, so a function that
 * calls back before it returns still does. Callbacks from the library's own threads are posted.
 *
 * A page can post any frame it likes, so nothing in one is trusted: pointers travel as numbers that
 * this program gave out and looks up again, and counts are held against the bytes that came along.
 */

import {
  C_FRAME,
  type CFunction,
  type CModuleInterface,
  type CResult,
  type CScalar,
  type CValue,
} from './c-module-interface.ts';
import type { CHeaderInterface } from './c-module-header.ts';

type HostFunction = Extract<CFunction, { params: CValue[] }>;
type ReceivedArray = Extract<CValue, { kind: 'array' }>;

/** `void` comes first: `RUNTIME` knows it by its position. Strings the library returned have a type of their own. */
const VOID_TYPE = 'void';
const RETURNED_TEXT_TYPE = 'char';

export function generateCModuleHostSource(
  { module, spellings }: CHeaderInterface,
  headerFiles: readonly string[]
): string {
  const types = handleTypes(module);
  const parts: string[] = [
    headerFiles.map((file) => `#include ${JSON.stringify(file)}`).join('\n'),
    `#define MAX_CALLBACKS ${Math.max(1, ...module.functions.map(callbackCount))}`,
    RUNTIME,
    `static const char *const handle_types[] = { ${types.map((type) => JSON.stringify(type)).join(', ')} };`,
    HANDLES,
  ];
  module.records.forEach((_, index) => {
    const { type } = spellings.records[index]!;
    parts.push(
      `static void put_record_${index}(Writer *out, const ${type} *value);`,
      `static const ${type} *get_record_${index}(Reader *in, const char *caller);`
    );
  });
  module.records.forEach((record, index) => {
    const { type, fields } = spellings.records[index]!;
    const values = record.fields.map((field) => field.value);
    const names = fields.map((field) => `value->${field}`);
    parts.push(
      `static void put_record_${index}(Writer *out, const ${type} *value) {
  put_integer(out, value != NULL);
  if (!value) return;
${values.map((value, at) => `  ${putValue(types, value, names, at)}`).join('\n')}
}`,
      `static const ${type} *get_record_${index}(Reader *in, const char *caller) {
  if (!get_integer(in)) return NULL;
  ${type} *value = frame_memory(in, sizeof *value);
${values.flatMap((value, at) => (value.kind === 'array' ? [`  size_t size${at};`] : [])).join('\n')}
${values.map((value, at) => `  ${names[at]} = ${getValue(types, value, at)};`).join('\n')}
${values.flatMap((value, at) => (value.kind === 'array' ? [`  ${checkCount(value, names, at)}`] : [])).join('\n')}
  return value;
}`
    );
  });

  const calls = module.functions.map((fn, index) => {
    const spelling = spellings.functions[index];
    if ('unsupported' in fn || !spelling) return 'NULL';
    if (needsOnlyClosure(module, fn)) parts.push(`static Closure only_${index};`);
    fn.params.forEach((value, at) => {
      if (value.kind === 'callback') parts.push(trampoline(types, module, spellings, fn, index, at, value.callback));
    });
    parts.push(callBody(types, module, fn, spelling, index));
    return `call_${index}`;
  });
  parts.push(
    `static void (*const calls[])(Reader *, Writer *) = { ${[...calls, 'NULL'].join(', ')} };
static const uint64_t call_count = ${calls.length};`,
    MAIN
  );
  return `${parts.join('\n\n')}\n`;
}

function handleTypes({ functions, callbacks, records }: CModuleInterface): string[] {
  const values = [
    ...functions.flatMap((fn) => ('unsupported' in fn ? [] : [...fn.params, fn.result])),
    ...callbacks.flatMap((callback) => [...callback.params, callback.result]),
    ...records.flatMap((record) => record.fields.map((field) => field.value)),
  ];
  const named = values.flatMap((value) => (value.kind === 'handle' ? [value.type] : []));
  return [...new Set([VOID_TYPE, RETURNED_TEXT_TYPE, ...named])];
}

function callbackCount(fn: CFunction): number {
  return 'unsupported' in fn ? 0 : fn.params.filter((value) => value.kind === 'callback').length;
}

function hasContext(values: readonly CValue[]): boolean {
  return values.some((value) => value.kind === 'context');
}

/** Whether some callback of `fn` can't say which registration it belongs to. */
function needsOnlyClosure(module: CModuleInterface, fn: HostFunction): boolean {
  return fn.params.some(
    (value) =>
      value.kind === 'callback' &&
      !(hasContext(fn.params) && hasContext(module.callbacks[value.callback]!.params))
  );
}

function callBody(
  types: readonly string[],
  module: CModuleInterface,
  fn: HostFunction,
  spelling: { name: string; params: string[]; result: string },
  index: number
): string {
  const callbacks = fn.params.flatMap((value, at) => (value.kind === 'callback' ? [at] : []));
  const arrays = fn.params.flatMap((value, at) => (value.kind === 'array' ? [{ value, at }] : []));
  const names = fn.params.map((_, at) => `p${at}`);
  const lines = [`const char *caller = "${spelling.name}";`, ...arrays.map(({ at }) => `size_t size${at};`)];
  fn.params.forEach((value, at) => {
    if (value.kind === 'callback' || value.kind === 'context') lines.push(`uint64_t p${at} = get_integer(in);`);
    else if (value.kind === 'inout') {
      lines.push(`bool has${at} = get_integer(in); ${scalarType(value.scalar)} p${at} = ${getScalar(value.scalar)};`);
    } else lines.push(`__typeof__(${spelling.params[at]}) p${at} = ${getValue(types, value, at)};`);
  });
  lines.push(...arrays.map(({ value, at }) => checkCount(value, names, at)));
  const passed = fn.params.map((value, at) => {
    if (value.kind === 'callback') return `p${at} ? trampoline_${index}_${at} : NULL`;
    if (value.kind === 'inout') return `has${at} ? (void *)&p${at} : NULL`;
    if (value.kind === 'context') return `closure_for(p${at}, app_functions)`;
    return `p${at}`;
  });
  if (callbacks.length > 0) {
    lines.push(
      `const uint32_t app_functions[MAX_CALLBACKS] = { ${callbacks.map((at) => `(uint32_t)p${at}`).join(', ')} };`
    );
    if (needsOnlyClosure(module, fn)) {
      lines.push(`remember_only(&only_${index}, app_functions, caller);`);
    }
  }
  const call = `${spelling.name}(${passed.join(', ')})`;
  if (fn.result.kind === 'void') lines.push(`${call};`, 'put_integer(out, 0);');
  else {
    lines.push(
      `__typeof__(${call}) result = ${call};`,
      fn.result.kind === 'text'
        ? `put_integer(out, issue_handle(result, ${types.indexOf(RETURNED_TEXT_TYPE)})); put_text(out, result);`
        : putValue(types, fn.result, ['result'], 0)
    );
  }
  fn.params.forEach((value, at) => {
    if (value.kind === 'inout') lines.push(`${putScalar(value.scalar, `p${at}`)};`);
    if (value.kind === 'array' && value.writable) lines.push(`put_data(out, p${at}, size${at});`);
  });
  return `static void call_${index}(Reader *in, Writer *out) {
${lines.map((line) => `  ${line}`).join('\n')}
}`;
}

/** An `inout` count is a variable of its own here, just like a plain one. */
function checkCount(array: ReceivedArray, names: readonly string[], at: number): string {
  // A missing array of a declared length is how C leaves out an output, and address 0 is never mapped.
  if ('length' in array) return `if (${names[at]}) check_count(${array.length}, sizeof *${names[at]}, size${at}, caller);`;
  return `check_count((uint64_t)${names[array.countIndex]}, sizeof *${names[at]}, size${at}, caller);`;
}

function trampoline(
  types: readonly string[],
  module: CModuleInterface,
  spellings: CHeaderInterface['spellings'],
  fn: HostFunction,
  functionIndex: number,
  paramIndex: number,
  callbackIndex: number
): string {
  const { params, result } = module.callbacks[callbackIndex]!;
  const spelling = spellings.callbacks[callbackIndex]!;
  const slot = fn.params.slice(0, paramIndex).filter((value) => value.kind === 'callback').length;
  const names = params.map((_, at) => `a${at}`);
  const context = params.findIndex((value) => value.kind === 'context');
  const closure = context >= 0 && hasContext(fn.params) ? names[context] : `&only_${functionIndex}`;
  const lines = [
    `const Closure *closure = ${closure};`,
    `Writer message = begin_callback(${callbackIndex}, closure->functions[${slot}]);`,
    'Writer *out = &message;',
    ...params.map((value, at) =>
      value.kind === 'context' ? 'put_integer(out, closure->context);' : putValue(types, value, names, at)
    ),
  ];
  if (result.kind === 'void') lines.push('deliver(out, NULL, false);');
  else {
    lines.push(
      'Reader reply;',
      'Reader *in = &reply;',
      'deliver(out, in, true);',
      `const char *caller = "a callback of ${spellings.functions[functionIndex]!.name}";`,
      `__typeof__(${spelling.result}) result = ${getValue(types, result, 0)};`,
      'free_frame(in);',
      'return result;'
    );
  }
  const declared = params.map((_, at) => `__typeof__(${spelling.params[at]}) a${at}`).join(', ');
  return `static ${spelling.result} trampoline_${functionIndex}_${paramIndex}(${declared || 'void'}) {
${lines.map((line) => `  ${line}`).join('\n')}
}`;
}

function putValue(
  types: readonly string[],
  value: CValue | Exclude<CResult, { kind: 'void' }>,
  names: readonly string[],
  at: number
): string {
  const name = names[at]!;
  switch (value.kind) {
    case 'scalar':
      return `${putScalar(value.scalar, name)};`;
    case 'text':
      return `put_text(out, ${name});`;
    case 'array': {
      const count = 'length' in value ? value.length : `(size_t)${names[value.countIndex]}`;
      return `put_data(out, ${name}, ${count} * sizeof *${name});`;
    }
    case 'record':
      return `put_record_${value.record}(out, ${name});`;
    case 'handle':
      return `put_integer(out, issue_handle(${name}, ${types.indexOf(value.type)}));`;
    case 'callback':
    case 'context':
    case 'inout':
    case 'returned-text':
      throw new Error(`a ${value.kind} can't travel from the library to the app`);
  }
}

function getValue(
  types: readonly string[],
  value: CValue | Exclude<CResult, { kind: 'void' }>,
  at: number
): string {
  switch (value.kind) {
    case 'scalar':
      return getScalar(value.scalar);
    case 'text':
      return 'get_text(in)';
    case 'array':
      return `get_data(in, &size${at})`;
    case 'record':
      return `get_record_${value.record}(in, caller)`;
    case 'handle':
      return `find_handle(get_integer(in), ${types.indexOf(value.type)}, caller)`;
    case 'returned-text':
      return `find_handle(get_integer(in), ${types.indexOf(RETURNED_TEXT_TYPE)}, caller)`;
    case 'callback':
    case 'context':
    case 'inout':
      throw new Error(`a ${value.kind} isn't read by value`);
  }
}

function putScalar(scalar: CScalar, name: string): string {
  return scalar === 'f32' || scalar === 'f64' ? `put_float(out, ${name})` : `put_integer(out, (uint64_t)${name})`;
}

function getScalar(scalar: CScalar): string {
  return scalar === 'f32' || scalar === 'f64' ? 'get_float(in)' : `(${scalarType(scalar)})get_integer(in)`;
}

function scalarType(scalar: CScalar): string {
  const types: Record<CScalar, string> = {
    bool: 'bool',
    char: 'char',
    i8: 'int8_t',
    u8: 'uint8_t',
    i16: 'int16_t',
    u16: 'uint16_t',
    i32: 'int32_t',
    u32: 'uint32_t',
    i64: 'int64_t',
    u64: 'uint64_t',
    long: 'long',
    ulong: 'unsigned long',
    f32: 'float',
    f64: 'double',
  };
  return types[scalar];
}

const RUNTIME = `#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/random.h>
#include <unistd.h>

typedef struct { uint8_t *bytes; size_t count, capacity; } Writer;
typedef struct Block { struct Block *next; } Block;
typedef struct { uint8_t *bytes; size_t count, at; Block *blocks; } Reader;
typedef struct Closure { uint64_t context; uint32_t functions[MAX_CALLBACKS]; struct Closure *next; } Closure;

static int requests, replies;
static pthread_t main_thread;
static pthread_mutex_t sending = PTHREAD_MUTEX_INITIALIZER;
static Closure *closures;

static _Noreturn void stop(const char *format, ...) {
  va_list values;
  va_start(values, format);
  fputs("openpeach: ", stderr);
  vfprintf(stderr, format, values);
  fputc('\\n', stderr);
  abort();
}

static void *checked(void *memory) {
  if (!memory) stop("out of memory");
  return memory;
}

static uint8_t *reserve(Writer *out, size_t count) {
  if (out->count + count > out->capacity) {
    out->capacity = (out->count + count) * 2;
    out->bytes = checked(realloc(out->bytes, out->capacity));
  }
  uint8_t *at = out->bytes + out->count;
  out->count += count;
  return at;
}

static void put_integer(Writer *out, uint64_t value) { memcpy(reserve(out, 8), &value, 8); }
static void put_float(Writer *out, double value) { memcpy(reserve(out, 8), &value, 8); }

static size_t padded(uint64_t count) { return (count + 8) / 8 * 8; }

static void put_data(Writer *out, const void *data, size_t count) {
  put_integer(out, data ? count : UINT64_MAX);
  if (!data) return;
  uint8_t *at = reserve(out, padded(count));
  memcpy(at, data, count);
  memset(at + count, 0, padded(count) - count);
}

static void put_text(Writer *out, const char *text) { put_data(out, text, text ? strlen(text) : 0); }

static uint8_t *take(Reader *in, size_t count) {
  if (count > in->count - in->at) stop("a frame is shorter than its contents");
  uint8_t *at = in->bytes + in->at;
  in->at += count;
  return at;
}

static uint64_t get_integer(Reader *in) { uint64_t value; memcpy(&value, take(in, 8), 8); return value; }
static double get_float(Reader *in) { double value; memcpy(&value, take(in, 8), 8); return value; }

static void *get_data(Reader *in, size_t *size) {
  uint64_t count = get_integer(in);
  *size = 0;
  if (count == UINT64_MAX) return NULL;
  if (count > in->count) stop("a frame is shorter than its contents");
  *size = count;
  return take(in, padded(count));
}

static char *get_text(Reader *in) {
  size_t size;
  char *text = get_data(in, &size);
  if (text) text[size] = 0;
  return text;
}

static void check_count(uint64_t count, size_t element, size_t size, const char *caller) {
  if (count > size / element) stop("%s got fewer elements than its count says", caller);
}

static void *frame_memory(Reader *in, size_t count) {
  Block *block = checked(calloc(1, sizeof(Block) + count));
  block->next = in->blocks;
  in->blocks = block;
  return block + 1;
}

static void free_frame(Reader *in) {
  for (Block *block = in->blocks; block;) {
    Block *next = block->next;
    free(block);
    block = next;
  }
  free(in->bytes);
}

/* The same registration gives the same pointer back, so calling a function often doesn't add up. */
static void *closure_for(uint64_t context, const uint32_t functions[MAX_CALLBACKS]) {
  for (Closure *known = closures; known; known = known->next) {
    if (known->context == context && !memcmp(known->functions, functions, sizeof known->functions)) return known;
  }
  Closure *closure = checked(calloc(1, sizeof *closure));
  closure->context = context;
  memcpy(closure->functions, functions, sizeof closure->functions);
  closure->next = closures;
  closures = closure;
  return closure;
}

/* Without a context the library can't say which registration it is calling, so there is only one. */
static void remember_only(Closure *only, const uint32_t functions[MAX_CALLBACKS], const char *name) {
  for (int at = 0; at < MAX_CALLBACKS; at++) {
    if (!functions[at]) continue;
    if (only->functions[at] && only->functions[at] != functions[at]) {
      stop("%s got a second callback, and its callbacks have no context to tell them apart", name);
    }
    only->functions[at] = functions[at];
  }
}

static void write_all(const void *data, size_t count) {
  for (const uint8_t *at = data; count;) {
    ssize_t wrote = write(replies, at, count);
    if (wrote < 0 && errno == EINTR) continue;
    if (wrote <= 0) _exit(0);
    at += wrote;
    count -= (size_t)wrote;
  }
}

static bool read_all(void *data, size_t count) {
  for (uint8_t *at = data; count;) {
    ssize_t got = read(requests, at, count);
    if (got < 0 && errno == EINTR) continue;
    if (got <= 0) return false;
    at += got;
    count -= (size_t)got;
  }
  return true;
}

static void send_frame(Writer *out) {
  uint64_t count = out->count;
  pthread_mutex_lock(&sending);
  write_all(&count, 8);
  write_all(out->bytes, out->count);
  pthread_mutex_unlock(&sending);
  free(out->bytes);
}

static void serve(Reader *result);

static Writer begin_callback(uint64_t callback, uint32_t function) {
  Writer out = { 0 };
  put_integer(&out, pthread_equal(pthread_self(), main_thread) ? ${C_FRAME.callback} : ${C_FRAME.posted});
  put_integer(&out, callback);
  put_integer(&out, function);
  return out;
}

static void deliver(Writer *out, Reader *result, bool answers) {
  bool waits = pthread_equal(pthread_self(), main_thread);
  if (answers && !waits) stop("a callback that returns a value was called from another thread");
  send_frame(out);
  if (!waits) return;
  Reader reply;
  serve(result ? result : &reply);
  if (!result) free_frame(&reply);
}`;

/**
 * The table of pointers that the page knows by number. Each number has 32 random bits, so it's good
 * for one object in one process only, and it's gone once the object's memory is freed.
 */
const HANDLES = `typedef struct { uint64_t id; const void *pointer; uint32_t type; } Handle;

static pthread_mutex_t handle_lock = PTHREAD_MUTEX_INITIALIZER;
static Handle *handles;     /* a slot without a pointer is free */
static uint32_t *by_address; /* the slots in use, in the order of their pointers */
static size_t handle_count, handle_capacity;

/* The table can't come from malloc, because it is locked while the library frees memory. */
static void *mapped(size_t size) {
  void *memory = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (memory == MAP_FAILED) stop("out of memory");
  return memory;
}

static void grow_handles(void) {
  size_t capacity = handle_capacity ? handle_capacity * 2 : (size_t)getpagesize() / sizeof(Handle);
  Handle *more_handles = mapped(capacity * sizeof(Handle));
  uint32_t *more_addresses = mapped(capacity * sizeof(uint32_t));
  if (handle_capacity) {
    memcpy(more_handles, handles, handle_capacity * sizeof(Handle));
    memcpy(more_addresses, by_address, handle_count * sizeof(uint32_t));
    munmap(handles, handle_capacity * sizeof(Handle));
    munmap(by_address, handle_capacity * sizeof(uint32_t));
  }
  handles = more_handles;
  by_address = more_addresses;
  handle_capacity = capacity;
}

static size_t first_handle_from(const void *pointer) {
  size_t low = 0, high = handle_count;
  while (low < high) {
    size_t middle = (low + high) / 2;
    if ((uintptr_t)handles[by_address[middle]].pointer < (uintptr_t)pointer) low = middle + 1;
    else high = middle;
  }
  return low;
}

static uint64_t issue_handle(const void *pointer, uint32_t type) {
  if (!pointer) return 0;
  pthread_mutex_lock(&handle_lock);
  size_t at = first_handle_from(pointer);
  for (; at < handle_count && handles[by_address[at]].pointer == pointer; at++) {
    const Handle *known = &handles[by_address[at]];
    if (known->type != type) continue;
    uint64_t id = known->id;
    pthread_mutex_unlock(&handle_lock);
    return id;
  }
  if (handle_count == handle_capacity) grow_handles();
  /* Slots are reused last first, and by_address keeps the free ones behind those in use. */
  static size_t slots_used;
  uint32_t slot = handle_count < slots_used ? by_address[handle_count] : (uint32_t)slots_used++;
  memmove(&by_address[at + 1], &by_address[at], (handle_count - at) * sizeof *by_address);
  by_address[at] = slot;
  handle_count++;
  uint32_t secret;
  if (getentropy(&secret, sizeof secret)) stop("no random numbers: %s", strerror(errno));
  uint64_t id = (uint64_t)(secret | 1) << 32 | slot;
  handles[slot] = (Handle){ .id = id, .pointer = pointer, .type = type };
  pthread_mutex_unlock(&handle_lock);
  return id;
}

static void *find_handle(uint64_t id, uint32_t type, const char *caller) {
  if (!id) return NULL;
  pthread_mutex_lock(&handle_lock);
  uint32_t slot = (uint32_t)id;
  const Handle *handle = slot < handle_capacity ? &handles[slot] : NULL;
  /* Type 0 is void, which every pointer converts to. */
  bool is_known = handle && handle->id == id && (type == 0 || handle->type == type);
  void *pointer = is_known ? (void *)handle->pointer : NULL;
  pthread_mutex_unlock(&handle_lock);
  if (!is_known) {
    stop("%s got a %s that this launch of the library didn't return, or has freed since", caller, handle_types[type]);
  }
  return pointer;
}

/* Called for all memory the library frees, on any thread. */
static void forget_handles(const void *block, size_t size) {
  pthread_mutex_lock(&handle_lock);
  size_t first = first_handle_from(block), end = first;
  while (end < handle_count && (uintptr_t)handles[by_address[end]].pointer - (uintptr_t)block < size) {
    handles[by_address[end++]].id = 0;
  }
  while (end > first) {
    /* Moves the slot behind those in use, where issue_handle takes it from. */
    uint32_t slot = by_address[first];
    memmove(&by_address[first], &by_address[first + 1], (handle_count - first - 1) * sizeof *by_address);
    by_address[--handle_count] = slot;
    end--;
  }
  pthread_mutex_unlock(&handle_lock);
}

#ifdef __APPLE__
#include <malloc/malloc.h>
/* Every malloc zone reports to this function, as it does for MallocStackLogging. A freed block is the
   second argument, and a moved one no longer has a size (libmalloc, private/stack_logging.h). */
extern void (*malloc_logger)(uint32_t type, uintptr_t, uintptr_t block, uintptr_t, uintptr_t result, uint32_t);
enum { STACK_LOGGING_TYPE_DEALLOC = 4 };
static void on_malloc(uint32_t type, uintptr_t zone, uintptr_t block, uintptr_t size, uintptr_t result, uint32_t skip) {
  if (!(type & STACK_LOGGING_TYPE_DEALLOC) || !block || result == block) return;
  size_t freed = malloc_size((void *)block);
  forget_handles((void *)block, freed ? freed : 1);
}
static void watch_memory(void) { malloc_logger = on_malloc; }
#elif defined(__GLIBC__)
#include <malloc.h>
/* The program's own free and realloc come before those of libc in every library it loads. */
extern void __libc_free(void *);
extern void *__libc_realloc(void *, size_t);
void free(void *block) {
  if (block) forget_handles(block, malloc_usable_size(block));
  __libc_free(block);
}
void *realloc(void *block, size_t size) {
  void *moved = __libc_realloc(block, size);
  if (block && moved != block && (moved || !size)) forget_handles(block, 1);
  return moved;
}
static void watch_memory(void) {}
#else
#error "OpenPeach can't tell what a C library frees on this system"
#endif`;

const MAIN = `/* Runs calls until the app answers the callback it was given. */
static void serve(Reader *result) {
  for (;;) {
    uint64_t count;
    if (!read_all(&count, 8)) _exit(0);
    Reader in = { .bytes = checked(malloc(count)), .count = count };
    if (!read_all(in.bytes, count)) _exit(0);
    uint64_t kind = get_integer(&in);
    if (kind == ${C_FRAME.result}) {
      *result = in;
      return;
    }
    uint64_t index = get_integer(&in);
    if (kind != ${C_FRAME.call} || index >= call_count || !calls[index]) stop("an unknown call arrived");
    Writer out = { 0 };
    put_integer(&out, ${C_FRAME.result});
    calls[index](&in, &out);
    send_frame(&out);
    free_frame(&in);
  }
}

int main(void) {
  /* The library may use stdin and stdout itself, so the frames get their own descriptors. */
  requests = dup(STDIN_FILENO);
  replies = dup(STDOUT_FILENO);
  int nothing = open("/dev/null", O_RDONLY);
  if (requests < 0 || replies < 0 || nothing < 0) stop("couldn't set up the pipes: %s", strerror(errno));
  dup2(nothing, STDIN_FILENO);
  dup2(STDERR_FILENO, STDOUT_FILENO);
  fcntl(requests, F_SETFD, FD_CLOEXEC);
  fcntl(replies, F_SETFD, FD_CLOEXEC);
  main_thread = pthread_self();
  watch_memory();
  Reader result;
  serve(&result);
  stop("an answer arrived without a callback");
}`;
