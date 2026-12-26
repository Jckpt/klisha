#import "dots.h"

enum { MOST = 64 };  // tabs at a time

// What a tab has on: nothing, how far its export is, the same in red where that failed, or green because it is done.
typedef enum { BARE, FILLS, FAILED, GREEN } Kind;
typedef struct { int64_t tab; double left, wide; Kind kind; double part; uint32_t ground; } Coat;

// The grounds of the tabs that are coloured, in dots. Blood draws their names and signs above them. The graphics card draws
// this, and only while something moves. For the main thread.
@interface KlishaCoats : KlishaDots
// Those there are now. One with `left` below 0 was closed. They slide to their places when `beat` is another than before,
// unless it is 0, as Blood has its tabs do.
- (void)put:(const Coat *)list count:(int)count beat:(double)beat;
@end
