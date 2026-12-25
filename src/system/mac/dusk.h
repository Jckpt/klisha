#import <AppKit/AppKit.h>

// How long a film takes to come through, in seconds.
static const double DAWN = 0.7;

// What is in the place of a film that does not show yet, all in dots: smoke, out of which a picture of the film comes. The film
// then comes through between the dots. The graphics card draws it, and only while it is seen. For the main thread.
@interface KlishaDusk : NSView
// Since when what is below shows through, or 0 while it does not.
- (void)dawn:(double)since;
// The picture of that name comes out of the smoke, or goes back into it when there is none. In another tab it is there at once.
- (void)picture:(NSData *)data named:(NSString *)name tab:(int64_t)tab;
- (void)show:(bool)on;
@end
