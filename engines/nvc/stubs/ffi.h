/* E7 stub: the sandbox refuses foreign subprograms, so libffi is never called. */
#ifndef E7_FFI_STUB_H
#define E7_FFI_STUB_H
#include <stddef.h>
typedef enum { FFI_OK = 0, FFI_BAD_TYPEDEF, FFI_BAD_ABI } ffi_status;
typedef enum { FFI_DEFAULT_ABI = 0 } ffi_abi;
typedef struct _ffi_type { size_t size; unsigned short alignment; unsigned short type; struct _ffi_type **elements; } ffi_type;
typedef struct { ffi_abi abi; unsigned nargs; ffi_type **arg_types; ffi_type *rtype; unsigned bytes; unsigned flags; } ffi_cif;
extern ffi_type ffi_type_void, ffi_type_uint8, ffi_type_sint8, ffi_type_uint16, ffi_type_sint16,
  ffi_type_uint32, ffi_type_sint32, ffi_type_uint64, ffi_type_sint64, ffi_type_float, ffi_type_double, ffi_type_pointer;
#define ffi_type_uchar ffi_type_uint8
#define ffi_type_schar ffi_type_sint8
#define ffi_type_sint ffi_type_sint32
#define ffi_type_uint ffi_type_uint32
#define ffi_type_slong ffi_type_sint32
#define ffi_type_ulong ffi_type_uint32
#define FFI_TYPE_STRUCT 13
typedef unsigned long ffi_arg;
typedef long ffi_sarg;
ffi_status ffi_prep_cif(ffi_cif *cif, ffi_abi abi, unsigned nargs, ffi_type *rtype, ffi_type **atypes);
void ffi_call(ffi_cif *cif, void (*fn)(void), void *rvalue, void **avalue);
#endif
