#import "dusk.h"
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

static const double GRAIN = 2;        // how wide a dot is, in points, as in `dither.blood`
enum { WIDE = 320, HIGH = 180 };      // how large a picture is kept

typedef struct { float w, h, time, seen, dawn; } Moment;

// A pixel for each dot. The layer makes them larger.
static NSString *const SHADER = @R"(
#include <metal_stdlib>
using namespace metal;
struct Moment { float w, h, time, seen, dawn; };

vertex float4 corner(uint i [[vertex_id]]) { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0, 1); }

static float chance(uint x, uint y) {
    uint h = x * 374761393u + y * 668265263u;
    h = (h ^ (h >> 13)) * 1274126177u;
    return float((h ^ (h >> 16)) & 0xffffu) / 65535.0;
}

static float cloud(float2 at) {
    uint2 i = uint2(at);
    float2 u = smoothstep(0.0, 1.0, fract(at));
    return mix(mix(chance(i.x, i.y), chance(i.x + 1, i.y), u.x), mix(chance(i.x, i.y + 1), chance(i.x + 1, i.y + 1), u.x), u.y);
}

fragment half4 dots(float4 at [[position]], constant Moment &m [[buffer(0)]], texture2d<float> still [[texture(0)]]) {
    // In which order the dots of a square of 8 by 8 are lit.
    uint2 dot = uint2(at.xy);
    uint order = 0;
    for (uint i = 0; i < 3; i++) order = order << 2 | (((dot.x ^ dot.y) >> i & 1) << 1) | (dot.y >> i & 1);
    float bar = (float(order) + 0.5) / 64.0;
    if (smoothstep(0.0, 1.0, m.dawn) > bar) return half4(0);
    float2 p = at.xy * 2.0;
    float2 q = p * float2(0.008, 0.013) + float2((3600.0 - m.time) * 0.09, m.time * 0.05);
    float dense = 0.75 * smoothstep(0.38, 0.85, 0.65 * cloud(q) + 0.35 * cloud(q * 2.1 + float2(7, 3)));
    if (m.seen > 0) {
        // As large as it fits, and black beside it.
        constexpr sampler soft(filter::linear, address::clamp_to_zero);
        float2 box = float2(m.w, m.h), all = float2(320, 180);
        float2 in = (p - box / 2) / (min(box.x / all.x, box.y / all.y) * all) + 0.5;
        dense = mix(dense, still.sample(soft, in).r * 0.95 + 0.12 * (dense - 0.3), m.seen);
    }
    return half4(half3(dense > bar ? mix(61.0, 138.0, m.seen) / 255.0 : 0.0), 1);
}
)";

// How bright a picture is, with what is beside it black. The darkest becomes black and the brightest white, so that it can be
// made out in dots.
static bool still_from(NSData *data, uint8_t *out) {
    NSImage *image = data.length ? [[NSImage alloc] initWithData:data] : nil;
    if (!image.valid || image.size.width < 1 || image.size.height < 1) return false;
    CGColorSpaceRef grey = CGColorSpaceCreateWithName(kCGColorSpaceGenericGrayGamma2_2);
    memset(out, 0, WIDE * HIGH);
    CGContextRef c = CGBitmapContextCreate(out, WIDE, HIGH, 8, WIDE, grey, (CGBitmapInfo)kCGImageAlphaNone);
    CGColorSpaceRelease(grey);
    if (!c) return false;
    double k = MIN(WIDE / image.size.width, HIGH / image.size.height), w = image.size.width * k, h = image.size.height * k;
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:c flipped:NO];
    NSGraphicsContext.currentContext.imageInterpolation = NSImageInterpolationHigh;
    [image drawInRect:NSMakeRect((WIDE - w) / 2, (HIGH - h) / 2, w, h)];
    NSGraphicsContext.currentContext = nil;
    CGContextRelease(c);
    int count[256] = {0}, low = 0, high = 255;
    for (int i = 0; i < WIDE * HIGH; i++) count[out[i]]++;
    for (int sum = count[0]; low < 254 && sum < WIDE * HIGH / 50; ) sum += count[++low];
    for (int sum = count[255]; high > low + 1 && sum < WIDE * HIGH / 50; ) sum += count[--high];
    double most = MAX(high - low, 48);  // one that is all of one tone stays so
    for (int i = 0; i < WIDE * HIGH; i++) out[i] = (uint8_t)(255 * MIN(1, MAX(0, (out[i] - low) / most)));
    return true;
}

@implementation KlishaDusk {
    CAMetalLayer *_dots;
    id<MTLCommandQueue> _queue;
    id<MTLRenderPipelineState> _way;
    id<MTLTexture> _still;
    CADisplayLink *_link;
    NSString *_name;      // of the picture that is there or wanted
    int64_t _tab;
    bool _there;          // whether that picture has come
    double _since;        // when what is below began to show through, or 0
    double _seen, _last;  // how far it is out of the smoke, and when that was
}

// Clicks go through to the Blood view underneath.
- (NSView *)hitTest:(NSPoint)p { (void)p; return nil; }

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    self.wantsLayer = YES;
    self.layer.cornerRadius = 8;
    self.layer.masksToBounds = YES;
    self.hidden = YES;
    id<MTLDevice> card = MTLCreateSystemDefaultDevice();
    NSError *wrong;
    id<MTLLibrary> all = [card newLibraryWithSource:SHADER options:nil error:&wrong];
    if (!all) { if (card) NSLog(@"dusk: %@", wrong); return self; }
    MTLRenderPipelineDescriptor *way = [MTLRenderPipelineDescriptor new];
    way.vertexFunction = [all newFunctionWithName:@"corner"];
    way.fragmentFunction = [all newFunctionWithName:@"dots"];
    way.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    _way = [card newRenderPipelineStateWithDescriptor:way error:nil];
    _queue = [card newCommandQueue];
    MTLTextureDescriptor *size = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm width:WIDE height:HIGH mipmapped:NO];
    _still = [card newTextureWithDescriptor:size];
    _dots = [CAMetalLayer layer];
    _dots.device = card;
    _dots.pixelFormat = MTLPixelFormatBGRA8Unorm;
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    _dots.colorspace = rgb;
    CGColorSpaceRelease(rgb);
    _dots.opaque = NO;
    _dots.magnificationFilter = kCAFilterNearest;
    [self.layer addSublayer:_dots];
    return self;
}

- (void)picture:(NSData *)data named:(NSString *)name tab:(int64_t)tab {
    bool other = tab != _tab;
    if (!other && _there && [name isEqual:_name]) return;
    if (other || ![name isEqual:_name]) {
        _tab = tab;
        _name = name;
        _there = false;
    }
    uint8_t all[WIDE * HIGH];
    if (data.length && still_from(data, all)) {
        [_still replaceRegion:MTLRegionMake2D(0, 0, WIDE, HIGH) mipmapLevel:0 withBytes:all bytesPerRow:WIDE];
        _there = true;
        if (!other) _seen = 0;
    }
    if (other) { _seen = _there; [self draw:true]; }
}

- (void)dawn:(double)since { _since = since; }

- (void)show:(bool)on {
    if (self.hidden == !on) return;
    self.hidden = !on;
    if (on && !_link && _way) {
        _link = [self displayLinkWithTarget:self selector:@selector(tick:)];
        [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    }
    _link.paused = !on;
    _last = 0;
    [self draw:true];
}

- (void)tick:(CADisplayLink *)link {
    (void)link;
    if (self.window.occlusionState & NSWindowOcclusionStateVisible) [self draw:false];
}

// `along`: together with all else that changes now, so that what was there before is not seen for a moment.
- (void)draw:(bool)along {
    if (self.hidden || !_way) return;
    @autoreleasepool {
        double now = CACurrentMediaTime(), passed = _last ? now - _last : 0;
        _last = now;
        _seen = MIN(1, MAX(0, _seen + (_there ? passed / 0.9 : -passed / 0.3)));
        double dawn = _since ? MIN(1, (now - _since) / DAWN) : 0;
        // Smoke is slow, and needs no more pictures than this.
        bool quick = (_seen > 0 && _seen < 1) || dawn > 0;
        CAFrameRateRange rate = quick ? CAFrameRateRangeMake(30, 60, 60) : CAFrameRateRangeMake(15, 24, 20);
        if (_link && _link.preferredFrameRateRange.preferred != rate.preferred) _link.preferredFrameRateRange = rate;
        NSSize s = self.bounds.size, count = NSMakeSize(ceil(s.width / GRAIN), ceil(s.height / GRAIN));
        if (count.width < 1 || count.height < 1) return;
        if (!CGSizeEqualToSize(_dots.drawableSize, count) || _dots.frame.origin.y != s.height - count.height * GRAIN) {
            [CATransaction begin];
            [CATransaction setDisableActions:YES];
            _dots.drawableSize = count;
            _dots.frame = CGRectMake(0, s.height - count.height * GRAIN, count.width * GRAIN, count.height * GRAIN);
            [CATransaction commit];
        }
        _dots.presentsWithTransaction = along;
        id<CAMetalDrawable> to = [_dots nextDrawable];
        if (!to) return;
        Moment m = { s.width, s.height, fmod(now, 3600), _seen * _seen * (3 - 2 * _seen), dawn };
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = to.texture;
        pass.colorAttachments[0].loadAction = MTLLoadActionDontCare;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLCommandBuffer> work = [_queue commandBuffer];
        id<MTLRenderCommandEncoder> pen = [work renderCommandEncoderWithDescriptor:pass];
        [pen setRenderPipelineState:_way];
        [pen setFragmentBytes:&m length:sizeof m atIndex:0];
        [pen setFragmentTexture:_still atIndex:0];
        [pen drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [pen endEncoding];
        if (!along) [work presentDrawable:to];
        [work commit];
        if (along) { [work waitUntilScheduled]; [to present]; }
    }
}
@end
