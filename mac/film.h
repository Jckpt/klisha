#import <AppKit/AppKit.h>

// A film in libmpv. It draws into surfaces, and every layer it is given shows the newest one, so the same picture can be
// in several places. For the main thread.
@interface KlishaFilm : NSObject
@property(readonly) NSString *source;      // what it was opened with
@property(readonly) int state;             // 1 loading, 2 ready, 3 failed
@property(readonly) NSString *why;         // what went wrong, in the words of mpv
@property(readonly) double duration;
@property(readonly) NSSize size;
@property(readonly) double time;           // where it is, or is on its way to
@property(readonly) bool seeking, waiting, playing;
@property(readonly) CALayer *big, *small;  // its places in the window and in the export popup
@property bool fresh;                      // it has not shown yet

- (instancetype)initWithVideo:(NSString *)video audio:(NSString *)audio headers:(NSArray<NSString *> *)headers source:(NSString *)source;
- (void)play:(bool)on;
- (void)seek:(double)at;
- (void)loud:(double)volume;
- (void)speed:(double)speed;
// While its tab does not show, it keeps its place and its last picture, but not what it takes to make new ones.
- (void)rest:(bool)on;
// The room for its largest picture, in pixels.
- (void)fit:(NSSize)room;
- (void)showIn:(CALayer *)layer;
- (void)leave:(CALayer *)layer;
// Lets go of mpv. The last picture stays in the layers.
- (void)close;
@end
