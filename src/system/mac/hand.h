#import <Foundation/Foundation.h>

// What Blood hands over, and what it is handed.
static inline NSString *text(const uint8_t *p, uint64_t n) {
    return n ? [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding] : @"";
}

// Copies `d` into `out` and returns its length, or 0 when it is too long.
static inline int64_t hand_data(NSData *d, uint8_t *out, uint64_t room) {
    if (!d.length || d.length > room) return 0;
    memcpy(out, d.bytes, d.length);
    return (int64_t)d.length;
}
static inline int64_t hand_over(NSString *s, uint8_t *out, uint64_t room) { return hand_data([s dataUsingEncoding:NSUTF8StringEncoding], out, room); }
