#import <AppKit/AppKit.h>

typedef enum { LOADING = 1, READY, BROKEN } State;  // 0 is no film at all

// A film in libmpv. It draws into surfaces, and both of its layers show the newest one. For the main thread.
@interface KlishaFilm : NSObject
@property(readonly) NSString *source;      // what it was opened with
@property(readonly) State state;
@property(readonly) NSString *why;         // what went wrong, in the words of mpv
@property(readonly) double duration;
@property(readonly) NSSize size;
@property(readonly) double time;           // where it is, or is on its way to
@property(readonly) bool seeking, waiting, playing;
@property(readonly) CALayer *big, *small;  // its places in the window and in the export popup
@property bool fresh;                      // it has not shown yet

// `cuts` are the parts that playing passes over, two numbers for each, in a film `length` seconds long.
- (instancetype)initWithVideo:(NSString *)video audio:(NSString *)audio headers:(NSArray<NSString *> *)headers source:(NSString *)source readyAt:(double)readyAt length:(double)length cuts:(const double *)cuts count:(int)count;
// About how many bytes of memory it takes.
@property(readonly) double memory;
- (void)play:(bool)on;
- (void)seek:(double)at;
- (void)loud:(double)volume;
- (void)speed:(double)speed;
// The parts that are there, each from one second to another, at most `room` of them. Returns how many.
- (int)parts:(double (*)[2])out room:(int)room;
// While its tab does not show, it keeps its place and its last picture, but not what it takes to make new ones.
- (void)rest:(bool)on;
// The room for its largest picture, in pixels, and the screen that shows it.
- (void)fit:(NSSize)room on:(NSScreen *)screen;
// Lets go of mpv. The last picture stays in the layers.
- (void)close;
@end
