#include <unwind.h>
_Unwind_Reason_Code _Unwind_Backtrace(_Unwind_Trace_Fn fn, void *arg) { (void)fn; (void)arg; return _URC_END_OF_STACK; }
_Unwind_Word _Unwind_GetIPInfo(struct _Unwind_Context *ctx, int *before) { (void)ctx; if (before) *before = 0; return 0; }
