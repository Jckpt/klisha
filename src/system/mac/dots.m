#import "dots.h"

static NSString *const BAR = @R"(
#include <metal_stdlib>
using namespace metal;
// In which order the dots of a square of 8 by 8 are lit.
static float bar(uint2 dot) {
    uint order = 0;
    for (uint i = 0; i < 3; i++) order = order << 2 | (((dot.x ^ dot.y) >> i & 1) << 1) | (dot.y >> i & 1);
    return (float(order) + 0.5) / 64.0;
}
)";

static id<MTLRenderPipelineState> way_of(id<MTLDevice> card, NSString *shader) {
    NSError *wrong;
    id<MTLLibrary> all = [card newLibraryWithSource:[BAR stringByAppendingString:shader] options:nil error:&wrong];
    if (!all) { if (card) NSLog(@"dots: %@", wrong); return nil; }
    MTLRenderPipelineDescriptor *way = [MTLRenderPipelineDescriptor new];
    way.vertexFunction = [all newFunctionWithName:@"corner"];
    way.fragmentFunction = [all newFunctionWithName:@"dots"];
    way.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    return [card newRenderPipelineStateWithDescriptor:way error:nil];
}

static CAMetalLayer *layer_on(id<MTLDevice> card) {
    CAMetalLayer *layer = [CAMetalLayer layer];
    layer.device = card;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    layer.colorspace = rgb;
    CGColorSpaceRelease(rgb);
    layer.opaque = NO;
    layer.magnificationFilter = kCAFilterNearest;
    return layer;
}

@implementation KlishaDots {
    id<MTLCommandQueue> _queue;
}

// Clicks go through to the Blood view underneath.
- (NSView *)hitTest:(NSPoint)p { (void)p; return nil; }

- (instancetype)initWithFrame:(NSRect)frame shader:(NSString *)shader {
    self = [super initWithFrame:frame];
    self.wantsLayer = YES;
    self.hidden = YES;
    id<MTLDevice> card = MTLCreateSystemDefaultDevice();
    _way = way_of(card, shader);
    _queue = [card newCommandQueue];
    _dots = layer_on(card);
    [self.layer addSublayer:_dots];
    return self;
}

- (void)run:(bool)on {
    if (on && !_link && _way) {
        _link = [self displayLinkWithTarget:self selector:@selector(tick:)];
        [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    }
    _link.paused = !on;
}

- (void)tick:(CADisplayLink *)link {
    (void)link;
    if (self.window.occlusionState & NSWindowOcclusionStateVisible) [self draw:false];
}

- (void)resize:(CGSize)count to:(CGRect)frame {
    at_once(^{
        self->_dots.drawableSize = count;
        self->_dots.frame = frame;
    });
}

- (void)draw:(bool)along { (void)along; }

- (void)present:(bool)along with:(void (NS_NOESCAPE ^)(id<MTLRenderCommandEncoder> pen))draw {
    @autoreleasepool {
        _dots.presentsWithTransaction = along;
        id<CAMetalDrawable> to = [_dots nextDrawable];
        if (!to) return;
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = to.texture;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLCommandBuffer> work = [_queue commandBuffer];
        id<MTLRenderCommandEncoder> pen = [work renderCommandEncoderWithDescriptor:pass];
        [pen setRenderPipelineState:_way];
        draw(pen);
        [pen endEncoding];
        if (!along) [work presentDrawable:to];
        [work commit];
        if (along) { [work waitUntilScheduled]; [to present]; }
    }
}
@end
