#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

// What `coat.m` needs too. The shaders are made of a function `corner` and one `dots`, and know `bar`: how dense a place must be
// for a dot there to be lit.
id<MTLRenderPipelineState> klisha_way(id<MTLDevice> card, NSString *shader);
CAMetalLayer *klisha_layer(id<MTLDevice> card);
// Draws a picture. `along`: together with all else that changes now, so that what was there before is not seen for a moment.
void klisha_present(CAMetalLayer *layer, id<MTLCommandQueue> queue, bool along, void (NS_NOESCAPE ^draw)(id<MTLRenderCommandEncoder> pen));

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
