// Bytes and texts, which are the same everywhere.
#include "os.h"
#include <stdlib.h>
#include <string.h>

bool add(Bytes *b, const void *p, size_t n) {
    if (b->n + n + 1 > b->room) {
        size_t room = (b->n + n + 1) * 3 / 2;
        uint8_t *more = realloc(b->p, room);
        if (!more) return false;
        b->p = more;
        b->room = room;
    }
    if (n) memcpy(b->p + b->n, p, n);
    b->n += n;
    b->p[b->n] = 0;
    return true;
}

void drop(Bytes *b) { free(b->p); *b = (Bytes){0}; }

char *text(const uint8_t *p, uint64_t n) {
    char *s = malloc(n + 1);
    if (!s) abort();
    if (n) memcpy(s, p, n);
    s[n] = 0;
    return s;
}

int64_t hand_over(const void *p, size_t n, uint8_t *out, uint64_t room) {
    if (!n || n > room) return 0;
    memcpy(out, p, n);
    return (int64_t)n;
}
