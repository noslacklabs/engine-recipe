/* E13 trial: Tcl links socket name lookups that no sta script can use here; keep the module to WASI imports. */
#include <netdb.h>
#include <stdint.h>
uint32_t _emscripten_lookup_name(const char *a) { (void) a; return 0; }
int getaddrinfo(const char *a, const char *b, const struct addrinfo *c, struct addrinfo **d) { return EAI_FAIL; }
int getnameinfo(const struct sockaddr *a, socklen_t b, char *c, socklen_t d, char *e, socklen_t f, int g) { return EAI_FAIL; }
