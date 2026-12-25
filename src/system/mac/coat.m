#import "coat.h"
#import "dusk.h"

enum { MOST = 64 };
static const double GLEAM = 2.27;     // how long it takes from one gleam to the next, in seconds

// These are the springs of `view.blood`: they slow down evenly and never go too far.
typedef struct { double to, off, speed, since, takes; } Spring;

static double pull(Spring s) { return 2 * M_PI / s.takes; }
static double at(Spring s, double now) {
    double t = now - s.since;
    return t > s.takes * 2.5 ? s.to : s.to + (s.off + (s.speed + pull(s) * s.off) * t) * exp(-pull(s) * t);
}
static bool moves(Spring s, double now) { return s.off != 0 && now - s.since <= s.takes * 2.5; }
static Spring rest(double to) { return (Spring){ .to = to, .takes = 1 }; }
static void aim(Spring *s, double to, double takes, double now) {
    if (to == s->to) return;
    double t = now - s->since, k = pull(*s), here = at(*s, now);
    double speed = moves(*s, now) ? (s->speed - k * (s->speed + k * s->off) * t) * exp(-k * t) : 0;
    *s = (Spring){ to, here - to, speed, now, takes };
}

typedef struct { Coat coat; Spring left, wide, part, soak; double green; uint32_t fill; } Worn;
typedef struct { float left, wide, part, soak, pours, gleam; uint32_t ground, fill; } Tab;
typedef struct { float w, h; } Room;

static NSString *const SHADER = @R"(
struct Tab { float left, wide, part, soak, pours, gleam; uint ground, fill; };
struct Room { float w, h; };
struct Spot { float4 at [[position]]; float2 p; uint tab [[flat]]; };

vertex Spot corner(uint i [[vertex_id]], uint n [[instance_id]], constant Tab *tabs [[buffer(0)]], constant Room &room [[buffer(1)]]) {
    float2 p = float2(i & 1, i >> 1) * float2(tabs[n].wide, room.h);
    return { float4((tabs[n].left + p.x) / room.w * 2 - 1, 1 - p.y / room.h * 2, 0, 1), p, n };
}

static float3 ink(uint hex) { return float3(hex >> 16 & 255, hex >> 8 & 255, hex & 255) / 255.0; }

// How dense a line `w` long is at `x` when it is filled as far as `part`. Its end falls apart over `soft` points.
static float filled(float part, float w, float soft, float x) {
    float end = part * (w + soft);
    return part >= 1 ? 1 : 1 - smoothstep(end - soft, end, x);
}

fragment float4 dots(Spot in [[stage_in]], constant Tab *tabs [[buffer(0)]], constant Room &room [[buffer(1)]]) {
    constant Tab &t = tabs[in.tab];
    float2 half_ = float2(t.wide, room.h) / 2, q = abs(in.p - half_) - half_ + 8;
    float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 8;
    float cover = clamp(0.5 - edge / fwidth(in.p.x), 0.0, 1.0);
    uint2 big = uint2(max(in.p, 0.0) / 2), small = uint2(max(in.p, 0.0));
    float x = (float(big.x) + 0.5) * 2;
    float3 c = ink(t.ground);
    if (t.part >= 0 && filled(t.part, t.wide, 44, x) > bar(big)) c = ink(t.fill);
    if ((t.pours > 0 ? filled(t.soak, t.wide, 60, x) : t.soak) > bar(big)) {
        // A gleam runs slanted over the green, in dots half as wide.
        float2 s = float2(small) + 0.5;
        float far = s.x + s.y * 0.8 - (t.gleam * 340 - 50);
        c = ink(1.1 * exp(-far * far / 1352) - 0.03 > bar(small) ? 0x26803f : 0x17492a);
    }
    return float4(c * cover, cover);
}
)";

@implementation KlishaCoats {
    CAMetalLayer *_dots;
    id<MTLCommandQueue> _queue;
    id<MTLRenderPipelineState> _way;
    CADisplayLink *_link;
    Worn _all[MOST];
    int _count;
    double _beat;
}

// Clicks go through to the Blood view underneath.
- (NSView *)hitTest:(NSPoint)p { (void)p; return nil; }

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    self.wantsLayer = YES;
    self.hidden = YES;
    id<MTLDevice> card = MTLCreateSystemDefaultDevice();
    _way = klisha_way(card, SHADER);
    _queue = [card newCommandQueue];
    _dots = klisha_layer(card);
    [self.layer addSublayer:_dots];
    return self;
}

- (void)put:(const Coat *)list count:(int)count beat:(double)beat {
    double now = CACurrentMediaTime();
    bool slides = beat != _beat && beat != 0, other = count != _count;
    _beat = beat;
    Worn before[MOST];
    int had = _count;
    memcpy(before, _all, sizeof before);
    _count = 0;
    for (int i = 0; i < count && _count < MOST; i++) {
        Coat c = list[i];
        Worn w = { .coat = { .tab = -1 } };
        for (int k = 0; k < had; k++) if (before[k].coat.tab == c.tab) w = before[k];
        bool fresh = w.coat.tab < 0;
        if (fresh && c.left < 0) { other = true; continue; }
        if (c.left < 0) { Coat last = w.coat; c.left = last.left; c.wide = 0; c.kind = last.kind; c.part = last.part; c.ground = last.ground; }
        other = other || fresh || c.left != w.coat.left || c.wide != w.coat.wide || c.kind != w.coat.kind || c.part != w.coat.part || c.ground != w.coat.ground;
        if (fresh) {
            // One that is seen again looks as it did.
            w = (Worn){ .left = rest(c.left), .wide = rest(c.wide), .part = rest(c.part), .soak = rest(c.kind == GREEN), .green = now };
        } else {
            if (slides || !c.wide) { aim(&w.left, c.left, 0.2, now); aim(&w.wide, c.wide, 0.2, now); }
            else if (c.left != w.coat.left || c.wide != w.coat.wide) { w.left = rest(c.left); w.wide = rest(c.wide); }
            if (c.kind == GREEN && w.coat.kind != GREEN) w.green = now;
            // An export that begins does so from the left, and one that is done stays full until the green is there.
            if (c.kind == FILLS && w.coat.kind != FILLS) w.part = rest(0);
            if (c.kind == FILLS || c.kind == FAILED) aim(&w.part, c.part, 0.4, now);
            else if (c.kind == GREEN && w.coat.kind != GREEN) w.part = rest(1);
            aim(&w.soak, c.kind == GREEN, c.kind == GREEN ? 0.7 : 0.5, now);
        }
        if (c.kind == FILLS || c.kind == FAILED) w.fill = c.kind == FAILED ? 0x5a2224 : 0x484848;
        else if (fresh) w.fill = 0x484848;
        w.coat = c;
        _all[_count++] = w;
    }
    if (self.hidden != !_count) { self.hidden = !_count; other = true; }
    NSSize s = self.bounds.size;
    double k = self.window.backingScaleFactor ?: 2;
    CGSize size = CGSizeMake(round(s.width * k), round(s.height * k));
    if (!CGSizeEqualToSize(_dots.drawableSize, size)) {
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        _dots.drawableSize = size;
        _dots.frame = self.bounds;
        [CATransaction commit];
        other = true;
    }
    if (_count && !_link && _way) {
        _link = [self displayLinkWithTarget:self selector:@selector(tick:)];
        [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    }
    _link.paused = !_count || ![self stirs:now];
    if (other) [self draw:true];
}

- (bool)stirs:(double)now {
    for (int i = 0; i < _count; i++) {
        Worn w = _all[i];
        if (w.coat.kind == GREEN || moves(w.left, now) || moves(w.wide, now) || moves(w.part, now) || moves(w.soak, now)) return true;
    }
    return false;
}

- (void)tick:(CADisplayLink *)link {
    if (self.window.occlusionState & NSWindowOcclusionStateVisible) [self draw:false];
    // The last picture is that of where all has come to.
    link.paused = ![self stirs:CACurrentMediaTime()];
}

- (void)draw:(bool)along {
    if (self.hidden || !_way || _dots.drawableSize.width < 1) return;
    double now = CACurrentMediaTime();
    Tab tabs[MOST];
    for (int i = 0; i < _count; i++) {
        Worn w = _all[i];
        bool green = w.coat.kind == GREEN;
        double soak = at(w.soak, now);
        tabs[i] = (Tab){ at(w.left, now), MAX(0, at(w.wide, now)), w.coat.kind == BARE || (green && soak > 0.995) ? -1 : at(w.part, now),
                         soak > 0.995 ? 1 : soak < 0.005 ? 0 : soak, green, fmod(MAX(0, now - w.green - 0.3), GLEAM) / GLEAM, w.coat.ground, w.fill };
    }
    Room room = { self.bounds.size.width, self.bounds.size.height };
    int count = _count;
    const Tab *first = tabs;
    klisha_present(_dots, _queue, along, ^(id<MTLRenderCommandEncoder> pen) {
        [pen setRenderPipelineState:self->_way];
        [pen setVertexBytes:first length:sizeof(Tab) * count atIndex:0];
        [pen setVertexBytes:&room length:sizeof room atIndex:1];
        [pen setFragmentBytes:first length:sizeof(Tab) * count atIndex:0];
        [pen setFragmentBytes:&room length:sizeof room atIndex:1];
        [pen drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:count];
    });
}
@end
