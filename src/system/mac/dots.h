#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

// Changes layers without the Mac sliding them to their places.
static inline void at_once(void (NS_NOESCAPE ^change)(void)) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    change();
    [CATransaction commit];
}

// A view the graphics card draws in dots, above Blood's own. The shader is made of a function `corner` and one `dots`, and knows
// `bar`: how dense a place must be for a dot there to be lit. For the main thread.
@interface KlishaDots : NSView {
    CAMetalLayer *_dots;
    id<MTLRenderPipelineState> _way;  // none when the card cannot
    CADisplayLink *_link;
}
- (instancetype)initWithFrame:(NSRect)frame shader:(NSString *)shader;
// Whether it is drawn anew with every picture of the screen, while the window is seen.
- (void)run:(bool)on;
- (void)tick:(CADisplayLink *)link;
- (void)resize:(CGSize)count to:(CGRect)frame;
// What the view says how to do. `along`: together with all else that changes now, so that what was there before is not seen for
// a moment.
- (void)draw:(bool)along;
- (void)present:(bool)along with:(void (NS_NOESCAPE ^)(id<MTLRenderCommandEncoder> pen))draw;
@end
