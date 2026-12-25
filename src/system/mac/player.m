// The film in a view above the Blood window's own view. Everything runs on the main thread.
#import "coat.h"
#import "dusk.h"
#import "film.h"
#import <QuartzCore/QuartzCore.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <objc/runtime.h>
#include <stdint.h>

@interface KlishaVideoView : NSView
@end
@implementation KlishaVideoView
// Clicks go through to the Blood view underneath.
- (NSView *)hitTest:(NSPoint)p { (void)p; return nil; }
@end

static KlishaFilm *g_film;
// The film in the quality before, on top until the new one stands at the same place.
static KlishaFilm *g_last;
static KlishaVideoView *g_view;
static KlishaVideoView *g_small;       // the same film in the export popup
static int g_screen;
static double g_volume = 1, g_speed = 1;
static KlishaCoats *g_coats;           // under the names of the tabs
static KlishaDusk *g_dusk;             // lies on the big one until that shows
// How much of a film that comes after nothing shows, from 0 to 1, and since when it does.
static double g_dawn = 1, g_lit;
// The loop of the app never empties the pool that this file is called in. Without one of its own in every function that
// touches the player, each film that was open would stay in memory.
static NSString *text(const uint8_t *p, uint64_t n) {
    return n ? [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding] : @"";
}

// Puts a film in its two places, under what is there.
static void put_in(KlishaFilm *film) {
    for (int i = 0; i < 2; i++) {
        CALayer *layer = i ? film.small : film.big, *place = (i ? g_small : g_view).layer;
        layer.autoresizingMask = kCALayerWidthSizable | kCALayerHeightSizable;
        layer.frame = place.bounds;
        [place insertSublayer:layer atIndex:0];
    }
}

static void take_out(KlishaFilm *film) {
    [film.big removeFromSuperlayer];
    [film.small removeFromSuperlayer];
}

// A rounded view for the film.
static KlishaVideoView *film_view(void) {
    KlishaVideoView *v = [[KlishaVideoView alloc] initWithFrame:NSZeroRect];
    v.wantsLayer = YES;
    v.layer.cornerRadius = 8;
    v.layer.masksToBounds = YES;
    return v;
}

static void put(KlishaVideoView *v, CALayer *layer, NSRect f) {
    if (NSEqualRects(f, v.frame)) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    v.frame = f;
    layer.frame = v.bounds;
    [CATransaction commit];
}

static void each_header(NSString *lines, void (^take)(NSString *name, NSString *value)) {
    for (NSString *line in [lines componentsSeparatedByString:@"\r\n"]) {
        NSRange colon = [line rangeOfString:@": "];
        if (colon.location != NSNotFound) take([line substringToIndex:colon.location], [line substringFromIndex:NSMaxRange(colon)]);
    }
}

static void attach(void) {
    if (g_view) return;
    for (NSWindow *w in NSApp.windows) {
        if (!(w.styleMask & NSWindowStyleMaskTitled)) continue;
        g_view = film_view();
        g_view.layer.backgroundColor = NSColor.blackColor.CGColor;  // hides the small one beside a narrow film
        g_small = film_view();
        g_view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [w.contentView addSubview:g_view positioned:NSWindowAbove relativeTo:nil];
        g_dusk = [[KlishaDusk alloc] initWithFrame:NSZeroRect];
        g_dusk.autoresizingMask = g_view.autoresizingMask;
        [w.contentView addSubview:g_dusk positioned:NSWindowAbove relativeTo:g_view];
        g_coats = [[KlishaCoats alloc] initWithFrame:NSZeroRect];
        [w.contentView addSubview:g_coats positioned:NSWindowAbove relativeTo:g_view];
        return;
    }
}

// What Blood draws above all else: the bar on the film, the tabs, the popups.
static NSView *over_all(NSView *root) {
    for (NSView *v in root.subviews) if ([v isKindOfClass:NSClassFromString(@"UiOverlayMetalView")]) return v;
    return nil;
}

// When the window jumps to another size, the last picture of that would show in the old size and place until the next one is
// drawn. So it stays unseen until then, but never for long. `anew`: the window has just jumped.
static void hide_old(bool anew) {
    static double since, right;
    static __weak CALayer *hidden;
    double now = CACurrentMediaTime();
    float opacity = 0;
    if (anew) {
        since = now;
        right = 0;
        hidden.opacity = 1;
        hidden = over_all(g_view.superview).layer;
    } else {
        if (!hidden) return;
        NSView *over = over_all(g_view.superview);
        NSSize want = [over convertSizeToBacking:over.bounds.size];
        CGSize is = [hidden isKindOfClass:CAMetalLayer.class] ? ((CAMetalLayer *)hidden).drawableSize : CGSizeZero;
        if (fabs(want.width - is.width) > 2 || fabs(want.height - is.height) > 2) right = 0;
        else if (!right) right = now;
        // The picture shows a moment after it is drawn.
        if (!(right && now - right > 0.02) && now - since < 0.25) return;
        opacity = 1;
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    hidden.opacity = opacity;
    [CATransaction commit];
    if (opacity) hidden = nil;
}

// The popup is drawn in a view that Blood lays over all others while something is in it, so the small film goes into that.
// Until then it waits behind the big one, for a film put in a new place takes a while to show its picture.
static void layout_small(NSView *root, NSSize s) {
    NSView *over = g_screen == 2 ? over_all(root) : nil;
    g_small.hidden = g_view.hidden;
    if (!over) {
        if (g_small.superview != root) [root addSubview:g_small positioned:NSWindowBelow relativeTo:g_view];
        put(g_small, g_film.small, NSMakeRect(24, root.isFlipped ? 48 : s.height - 48 - 152, 270, 152));
        return;
    }
    if (g_small.superview != over) [over addSubview:g_small];
    double top = floor(s.height / 2) - 76;
    put(g_small, g_film.small, NSMakeRect(floor(s.width / 2) - 288, over.isFlipped ? top : s.height - top - 152, 270, 152));
}

static bool g_filled;   // whether the window has the look of the full screen
static NSWindow *g_cover;   // stays behind the window on the full screen, for the corners and the strip beside the camera

// These places are those that `view.blood` leaves free: `BESIDE` the film and below it, and `ABOVE` it for the bar with the tabs.
static const double ABOVE = 40, BESIDE = 8;

static void unveil(float opacity) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    g_film.big.opacity = g_film.small.opacity = opacity;
    [CATransaction commit];
}
static void drop_last(void) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    take_out(g_last);
    [CATransaction commit];
    g_last = nil;
}

// A new film shows its beginning first, and the place it was sent to a picture or two after it says that it is there.
// So it stays unseen until then.
static void take_over(void) {
    static double since;
    if (!g_film.fresh) return;
    double now = CACurrentMediaTime();
    bool there = g_film.state == 3 || (g_film.state == 2 && g_film.big.contents && !g_film.seeking);
    if (!there) since = now;
    else if (now - since > 0.06 && g_screen) {
        g_film.fresh = false;
        g_lit = now;
        unveil(1);
        drop_last();
    }
}

int32_t klisha_dim(void);

static void layout(void) {
    take_over();
    NSView *root = g_view.superview;
    if (!root) return;
    NSSize s = root.bounds.size;
    g_view.hidden = g_screen == 0 || !(g_film || g_last) || g_film.state == 3;  // what went wrong is written below
    layout_small(root, s);
    double h = MAX(1, s.height - ABOVE - BESIDE);
    put(g_view, g_film.big, g_filled ? root.bounds : NSMakeRect(BESIDE, root.isFlipped ? ABOVE : BESIDE, MAX(1, s.width - 2 * BESIDE), h));
    [g_film fit:[root convertSizeToBacking:g_view.frame.size]];
    g_view.layer.cornerRadius = g_filled ? 0 : 8;
    if (!NSEqualRects(g_dusk.frame, g_view.frame)) g_dusk.frame = g_view.frame;
    g_dusk.layer.cornerRadius = g_view.layer.cornerRadius;
    if (g_dawn < 1 && !g_film.fresh) g_dawn = MIN(1, (CACurrentMediaTime() - g_lit) / DAWN);
    // Where no film is open it is the ground of the window. It goes on by itself between two calls.
    [g_dusk dawn:g_screen && g_dawn > 0 ? g_lit : 0];
    [g_dusk show:!g_screen || klisha_dim()];
}

// The window can be made larger and smaller, and keeps its shape.
static const double SHAPE = 0.5625;   // how tall the place of the film is for its width, whatever film is in it

static NSSize shaped(NSWindow *w, double wide) {
    NSRect most = [w contentRectForFrameRect:(w.screen ?: NSScreen.mainScreen).visibleFrame];
    wide = MIN(wide, MIN(most.size.width, (most.size.height - ABOVE - BESIDE) / SHAPE + 2 * BESIDE));
    // Room for the popups.
    wide = round(MAX(wide, MAX(640, 330 / SHAPE + 2 * BESIDE)));
    return NSMakeSize(wide, ABOVE + BESIDE + round((wide - 2 * BESIDE) * SHAPE));
}

// While the Mac resizes a window it keeps every event to itself, and Blood draws nothing until the button is let go.
// So a press on an edge is taken here, and each move of the pointer is an event like any other.
// A press of the middle button, which Blood does not hear of: from the top left of the window, until it is asked for.
static NSPoint g_middle;
static bool g_pressed;

// When the window comes to fill the screen under the pointer, the Mac goes on to name the window behind it in every move of
// the pointer, and Blood takes only what is for its own.
static void hear_moves(NSWindow *w) {
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMouseMoved handler:^NSEvent *(NSEvent *e) {
        if (!g_filled || e.window == w || !NSPointInRect(NSEvent.mouseLocation, w.frame)) return e;
        [NSApp postEvent:[NSEvent mouseEventWithType:e.type location:[w convertPointFromScreen:NSEvent.mouseLocation] modifierFlags:e.modifierFlags timestamp:e.timestamp windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0] atStart:YES];
        return nil;
    }];
}

static void hear_middle(NSWindow *w) {
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskOtherMouseUp handler:^NSEvent *(NSEvent *e) {
        if (e.window != w || e.buttonNumber != 2 || !e.CGEvent || g_filled) return e;
        NSPoint at = CGEventGetLocation(e.CGEvent);  // from the top left of the first screen
        g_middle = NSMakePoint(at.x - w.frame.origin.x, at.y - (NSMaxY(NSScreen.screens[0].frame) - NSMaxY(w.frame)));
        g_pressed = true;
        return nil;
    }];
}

int32_t klisha_middle(void) {
    bool was = g_pressed;
    g_pressed = false;
    return was;
}
double klisha_middle_x(void) { return g_middle.x; }
double klisha_middle_y(void) { return g_middle.y; }
// Where the pointer is now, from the top left of the window.
double klisha_pointer_x(void) { return NSEvent.mouseLocation.x - g_view.window.frame.origin.x; }
double klisha_pointer_y(void) { return NSMaxY(g_view.window.frame) - NSEvent.mouseLocation.y; }
double klisha_wide(void) { return g_view.superview.bounds.size.width; }

static void resize_by_hand(NSWindow *w) {
    static NSPoint from;     // where the pointer took the edge, from the top left of the screen
    static NSRect was;
    static int across, down; // which edge: -1 is left or top, 1 is right or bottom
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp handler:^NSEvent *(NSEvent *e) {
        if (e.window != w || !e.CGEvent || g_filled) return e;
        NSPoint at = CGEventGetLocation(e.CGEvent);
        if (e.type == NSEventTypeLeftMouseDown) {
            NSPoint p = e.locationInWindow;
            NSSize s = w.frame.size;
            double left = p.x, right = s.width - p.x, bottom = p.y, top = s.height - p.y;
            bool edge = MIN(left, right) < 6 || bottom < 6 || top < 4;
            // Near a corner, both.
            across = !edge ? 0 : left < 16 ? -1 : right < 16 ? 1 : 0;
            down = !edge ? 0 : top < 16 ? -1 : bottom < 16 ? 1 : 0;
            from = at;
            was = w.frame;
            return edge ? nil : e;
        }
        if (!across && !down) return e;
        if (e.type == NSEventTypeLeftMouseUp) { across = down = 0; return nil; }
        double by_width = across * (at.x - from.x), by_height = down * (at.y - from.y) / SHAPE;
        NSSize to = shaped(w, was.size.width + (fabs(by_width) >= fabs(by_height) ? by_width : by_height));
        // The other edge stays where it is.
        [w setFrame:NSMakeRect(across < 0 ? NSMaxX(was) - to.width : was.origin.x, down < 0 ? was.origin.y : NSMaxY(was) - to.height, to.width, to.height) display:YES];
        return nil;
    }];
}

// What the green button makes of the window. Added to the class of its delegate, which is Blood's.
static NSRect standard_frame(id me, SEL cmd, NSWindow *w, NSRect most) {
    (void)me; (void)cmd;
    NSSize s = [w frameRectForContentRect:(NSRect){NSZeroPoint, shaped(w, most.size.width)}].size;
    return NSMakeRect(round(NSMidX(most) - s.width / 2), round(NSMidY(most) - s.height / 2), s.width, s.height);
}

// The full screen and back, at once. The Mac's own takes the window to another space, slowly. So the window fills the screen
// where it is.
static NSRect g_home;       // the window before the full screen

// The screen without the strip beside the camera.
static NSRect whole(NSWindow *w) {
    NSScreen *on = w.screen ?: NSScreen.mainScreen;
    NSRect r = on.frame;
    r.size.height -= on.safeAreaInsets.top;
    return r;
}

static void fill(NSWindow *w, bool filled) {
    if (!g_cover) {
        g_cover = [[NSWindow alloc] initWithContentRect:NSZeroRect styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        g_cover.releasedWhenClosed = NO;
        g_cover.backgroundColor = NSColor.blackColor;
        g_cover.hasShadow = NO;
        g_cover.ignoresMouseEvents = YES;
        g_cover.animationBehavior = NSWindowAnimationBehaviorNone;
    }
    g_filled = filled;
    if (filled) {
        g_home = w.frame;
        [g_cover setFrame:(w.screen ?: NSScreen.mainScreen).frame display:YES];
        [w addChildWindow:g_cover ordered:NSWindowBelow];
    } else {
        [w removeChildWindow:g_cover];
        [g_cover orderOut:nil];
    }
    NSApp.presentationOptions = filled ? NSApplicationPresentationAutoHideDock | NSApplicationPresentationAutoHideMenuBar : NSApplicationPresentationDefault;
    for (NSNumber *b in @[ @(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton) ]) [w standardWindowButton:b.unsignedIntegerValue].hidden = filled;
    w.movable = !filled;
    w.toolbar.visible = !filled;
    [w setFrame:filled ? whole(w) : g_home display:NO];
}

// Whether the window has the look of the full screen.
int32_t klisha_filled(void) { return g_filled; }

int32_t klisha_space(void) { return CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, 49); }

// Whether the film plays and the pointer has rested for a while.
int32_t klisha_alone(void) {
    @autoreleasepool {
        if (!g_film.playing) return 0;
        for (NSNumber *kind in @[ @(kCGEventMouseMoved), @(kCGEventLeftMouseDragged), @(kCGEventLeftMouseUp), @(kCGEventLeftMouseDown) ])
            if (CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kind.unsignedIntValue) < 2.5) return 0;
        return 1;
    }
}

static void fetch(NSURL *from, void (^then)(NSData *data, NSURL *at)) {
    [[NSURLSession.sharedSession dataTaskWithURL:from completionHandler:^(NSData *data, NSURLResponse *r, NSError *e) {
        (void)e;
        dispatch_async(dispatch_get_main_queue(), ^{ then(data, r.URL); });
    }] resume];
}

// The icon a page names for itself.
static NSURL *icon_in(NSData *page, NSURL *at) {
    NSString *all = page ? [[NSString alloc] initWithData:page encoding:NSUTF8StringEncoding] ?: [[NSString alloc] initWithData:page encoding:NSISOLatin1StringEncoding] : @"";
    NSRange whole = NSMakeRange(0, all.length);
    NSRegularExpression *link = [NSRegularExpression regularExpressionWithPattern:@"<link\\b(?=[^>]*\\brel=[\"']?(?:shortcut )?icon\\b)[^>]*\\bhref=(?:\"([^\"]+)\"|'([^']+)'|([^\\s>]+))" options:NSRegularExpressionCaseInsensitive error:nil];
    NSTextCheckingResult *found = [link firstMatchInString:all options:0 range:whole];
    for (NSUInteger i = 1; found && i <= 3; i++) {
        NSRange r = [found rangeAtIndex:i];
        if (r.length) return [NSURL URLWithString:[[all substringWithRange:r] stringByReplacingOccurrencesOfString:@"&amp;" withString:@"&"] relativeToURL:at];
    }
    return nil;
}

enum { SIGN = 32 };   // as in player.blood

// The picture in RGBA, or nothing when it is none.
static NSData *sign_from(NSData *data) {
    NSImage *image = data ? [[NSImage alloc] initWithData:data] : nil;
    if (!image.valid) return nil;
    NSMutableData *all = [NSMutableData dataWithLength:SIGN * SIGN * 4];
    uint8_t *px = all.mutableBytes;
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(px, SIGN, SIGN, 8, SIGN * 4, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:c flipped:NO];
    NSGraphicsContext.currentContext.imageInterpolation = NSImageInterpolationHigh;
    double most = MAX(image.size.width, image.size.height), w = SIGN * image.size.width / most, h = SIGN * image.size.height / most;
    [image drawInRect:NSMakeRect((SIGN - w) / 2, (SIGN - h) / 2, w, h)];
    NSGraphicsContext.currentContext = nil;
    CGContextRelease(c);
    CGColorSpaceRelease(rgb);
    // Blood wants the colours as they are without the transparency.
    for (int i = 0; i < SIGN * SIGN * 4; i += 4) if (px[i + 3]) for (int k = 0; k < 3; k++) px[i + k] = (uint8_t)MIN(255, px[i + k] * 255 / px[i + 3]);
    return all;
}

// Copies the icon of a site into `out`, or returns 0 while there is none. The first call for a site fetches it, from the usual
// place or from where the page says it is. It is kept on the disk for a month, so that it is there at once the next time.
static NSURL *sign_file(NSString *site) {
    NSURL *all = [[NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:@"com.jckpt.klisha/signs"];
    [NSFileManager.defaultManager createDirectoryAtURL:all withIntermediateDirectories:YES attributes:nil error:nil];
    return [all URLByAppendingPathComponent:site];
}

static NSData *kept_sign(NSString *site) {
    NSURL *file = sign_file(site);
    NSDate *made = [NSFileManager.defaultManager attributesOfItemAtPath:file.path error:nil].fileModificationDate;
    NSData *sign = made && made.timeIntervalSinceNow > -30 * 86400 ? [NSData dataWithContentsOfURL:file] : nil;
    return sign.length == SIGN * SIGN * 4 ? sign : nil;
}

int32_t klisha_sign(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    static NSMutableDictionary<NSString *, NSData *> *signs;
    @autoreleasepool {
        if (!signs) signs = [NSMutableDictionary new];
        NSString *site = text(p, n);
        NSData *known = signs[site] ?: (signs[site] = kept_sign(site));
        if (known) {
            if (!known.length || known.length > room) return 0;
            memcpy(out, known.bytes, known.length);
            return 1;
        }
        signs[site] = [NSData data];
        NSURL *home = [NSURL URLWithString:[NSString stringWithFormat:@"https://%@/", site]];
        if (!home) return 0;
        fetch([NSURL URLWithString:@"favicon.ico" relativeToURL:home], ^(NSData *data, NSURL *at) {
            (void)at;
            NSData *sign = sign_from(data);
            if (sign) { signs[site] = sign; [sign writeToURL:sign_file(site) atomically:YES]; return; }
            fetch(home, ^(NSData *page, NSURL *there) {
                NSURL *icon = icon_in(page, there);
                if (icon) fetch(icon, ^(NSData *named, NSURL *from) {
                    (void)from;
                    NSData *sign = sign_from(named);
                    if (!sign) return;
                    signs[site] = sign;
                    [sign writeToURL:sign_file(site) atomically:YES];
                });
            });
        });
        return 0;
    }
}

// Sheets of small pictures, each fetched when one of its pictures is first asked for.
CF_RETURNS_RETAINED static CGImageRef picture_in(NSString *name, NSString *headers, int32_t col, int32_t row, int32_t cols, double tall) {
    static NSCache<NSString *, id> *sheets;   // a picture, or a note that it is on its way
    if (!sheets) { sheets = [NSCache new]; sheets.countLimit = 40; }
    id known = [sheets objectForKey:name];
    if (!known) {
        [sheets setObject:NSNull.null forKey:name];
        NSMutableURLRequest *ask = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:name]];
        each_header(headers, ^(NSString *key, NSString *value) { [ask setValue:value forHTTPHeaderField:key]; });
        [[NSURLSession.sharedSession dataTaskWithRequest:ask completionHandler:^(NSData *data, NSURLResponse *r, NSError *e) {
            (void)r; (void)e;
            dispatch_async(dispatch_get_main_queue(), ^{
                NSBitmapImageRep *image = data ? [NSBitmapImageRep imageRepWithData:data] : nil;
                if (image) [sheets setObject:image forKey:name]; else [sheets removeObjectForKey:name];
            });
        }] resume];
    }
    if (![known isKindOfClass:NSBitmapImageRep.class]) return NULL;
    // The last sheet may have fewer rows, so the height comes from the width.
    CGImageRef all = [known CGImage];
    double wide = (double)CGImageGetWidth(all) / cols;
    return CGImageCreateWithImageInRect(all, CGRectMake(col * wide, row * wide * tall, wide, wide * tall));
}

// The small picture above the line under the pointer, where `bubble` in `view.blood` leaves room for it.
void klisha_peek(const uint8_t *sheet, uint64_t sn, const uint8_t *h, uint64_t hn, int32_t col, int32_t row, int32_t cols, double tall, double left, double foot, double w, double high) {
    static KlishaVideoView *view;
    @autoreleasepool {
        NSView *root = g_view.superview, *over = sn ? over_all(root) : nil;
        if (!over) { [view removeFromSuperview]; return; }
        if (!view) {
            view = film_view();
            view.layer.cornerRadius = 5;
        }
        CGImageRef part = picture_in(text(sheet, sn), text(h, hn), col, row, cols, tall);
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        view.frame = NSMakeRect(left, over.isFlipped ? root.bounds.size.height - foot - high : foot, w, high);
        view.layer.contents = (__bridge id)part;
        [CATransaction commit];
        CGImageRelease(part);
        if (view.superview != over) [over addSubview:view];
    }
}

// Films from the Finder and links from a browser can be dropped anywhere on the window. It asks its delegate about them.
static NSMutableArray<NSString *> *g_dropped;
static bool g_dragged;  // something that can be dropped is over the window

static NSArray<NSURL *> *carried(id<NSDraggingInfo> drag) { return [drag.draggingPasteboard readObjectsForClasses:@[ NSURL.class ] options:nil]; }

static NSDragOperation drag_enters(id me, SEL cmd, id<NSDraggingInfo> drag) {
    (void)me; (void)cmd;
    g_dragged = carried(drag).count > 0;
    return g_dragged ? NSDragOperationCopy : NSDragOperationNone;
}

// It went away from the window, or was let go.
static void drag_leaves(id me, SEL cmd, id<NSDraggingInfo> drag) {
    (void)me; (void)cmd; (void)drag;
    g_dragged = false;
}

int32_t klisha_dragged(void) { return g_dragged; }

static BOOL drag_ends(id me, SEL cmd, id<NSDraggingInfo> drag) {
    (void)me; (void)cmd;
    for (NSURL *u in carried(drag)) [g_dropped addObject:u.isFileURL ? u.path : u.absoluteString];
    return YES;
}

static void take_drops(NSWindow *w) {
    g_dropped = [NSMutableArray array];
    Class c = [w.delegate class];
    NSString *drag = [NSString stringWithFormat:@"%s@:@", @encode(NSDragOperation)], *drop = [NSString stringWithFormat:@"%s@:@", @encode(BOOL)];
    class_addMethod(c, @selector(draggingExited:), (IMP)drag_leaves, "v@:@");
    class_addMethod(c, @selector(draggingEnded:), (IMP)drag_leaves, "v@:@");
    class_addMethod(c, @selector(draggingEntered:), (IMP)drag_enters, drag.UTF8String);
    class_addMethod(c, @selector(performDragOperation:), (IMP)drag_ends, drop.UTF8String);
    [w registerForDraggedTypes:@[ NSPasteboardTypeFileURL, NSPasteboardTypeURL ]];
}

static void fit(void) {
    NSWindow *w = g_view.window;
    if (!w) return;
    static bool ready;
    if (!ready) {
        ready = true;
        id boss = w.delegate;
        class_addMethod([boss class], @selector(windowWillUseStandardFrame:defaultFrame:), (IMP)standard_frame, "{CGRect={CGPoint=dd}{CGSize=dd}}@:@{CGRect={CGPoint=dd}{CGSize=dd}}");
        // The window asks what its delegate can do only when it gets one.
        w.delegate = nil;
        w.delegate = boss;
        w.collectionBehavior = NSWindowCollectionBehaviorFullScreenNone;
        resize_by_hand(w);
        hear_middle(w);
        hear_moves(w);
        take_drops(w);
        // The tabs lie on the Mac's bar, which has the colour of the window.
        w.toolbarStyle = NSWindowToolbarStyleUnifiedCompact;
        w.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
        // What shows for a moment where the window is larger than its last picture is as dark as the rest.
        for (NSView *v in w.contentView.subviews)
            if (v.class == NSView.class && v.layer.backgroundColor) v.layer.backgroundColor = [NSColor colorWithSRGBRed:10 / 255.0 green:10 / 255.0 blue:10 / 255.0 alpha:1].CGColor;
    }
    NSSize now = w.contentView.bounds.size, want = shaped(w, now.width);
    if (fabs(now.width - want.width) < 1 && fabs(now.height - want.height) < 1) return;
    NSRect f = w.frame, to = [w frameRectForContentRect:(NSRect){NSZeroPoint, want}];
    to.origin = NSMakePoint(round(NSMidX(f) - to.size.width / 2), round(NSMidY(f) - to.size.height / 2));
    // Not drawn here: the new size and the next picture of the window are to show together.
    [w setFrame:[w constrainFrameRect:to toScreen:w.screen] display:NO];
}

void klisha_place(int32_t screen) {
    @autoreleasepool {
        g_screen = screen;
        attach();
        bool filled = screen == 3;
        if (g_view.window && filled != g_filled) {
            hide_old(true);
            fill(g_view.window, filled);
        } else {
            hide_old(false);
            if (!filled) fit();
        }
        if (screen == 3 && NSApp.isActive && klisha_alone()) [NSCursor setHiddenUntilMouseMoves:YES];
        layout();
    }
}

void klisha_close(void) {
    @autoreleasepool {
        [g_film close];
        take_out(g_film);
        g_film = nil;
        g_dawn = 1;
        drop_last();
        g_view.hidden = YES;
    }
}

// The films of the tabs that do not show. Each waits with its picture, so that it is there at once when the tab is.
static NSMutableDictionary<NSNumber *, KlishaFilm *> *g_films;
static int64_t g_tab;

void klisha_tab(int64_t tab) {
    if (tab == g_tab) return;
    @autoreleasepool {
        attach();
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        drop_last();
        take_out(g_film);
        if (!g_films) g_films = [NSMutableDictionary dictionary];
        // One that is not loaded yet, or cannot be, is opened anew.
        if (g_film.state == 2) { [g_film rest:true]; g_films[@(g_tab)] = g_film; } else [g_film close];
        g_film = g_films[@(tab)];
        [g_film rest:false];
        [g_films removeObjectForKey:@(tab)];
        g_tab = tab;
        put_in(g_film);
        g_dawn = g_film.fresh ? 0 : 1;
        [g_film loud:g_volume];
        [g_film speed:g_speed];
        [CATransaction commit];
    }
}

void klisha_forget(int64_t tab) {
    if (tab == g_tab) { klisha_close(); return; }
    @autoreleasepool {
        [g_films[@(tab)] close];
        [g_films removeObjectForKey:@(tab)];
    }
}

int32_t klisha_open(const uint8_t *v, uint64_t vn, const uint8_t *a, uint64_t an, const uint8_t *h, uint64_t hn) {
    @autoreleasepool {
        attach();
        NSString *video = text(v, vn), *audio = text(a, an), *source = [NSString stringWithFormat:@"%@ %@", video, audio];
        if ([source isEqual:g_film.source] && g_film.state != 3) return 0;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        // One that never came to show gives way.
        if (g_last) take_out(g_film); else g_last = g_film;
        if (!g_last) g_dawn = 0;
        [g_film close];
        NSMutableArray *headers = [NSMutableArray array];
        each_header(text(h, hn), ^(NSString *name, NSString *value) { [headers addObject:[NSString stringWithFormat:@"%@: %@", name, value]]; });
        g_film = [[KlishaFilm alloc] initWithVideo:video audio:audio headers:headers source:source];
        put_in(g_film);
        unveil(0);
        [g_film loud:g_volume];
        [g_film speed:g_speed];
        layout();
        [CATransaction commit];
        return 1;
    }
}

// Whether a film was opened and does not show whole yet.
int32_t klisha_dim(void) { return g_film && g_film.state != 3 && g_dawn < 1; }
int32_t klisha_state(void) { return g_film.state; }
double klisha_time(void) { return g_film.time; }
double klisha_duration(void) { return g_film.duration; }
double klisha_width(void) { return g_film.size.width; }
double klisha_height(void) { return g_film.size.height; }
int32_t klisha_playing(void) { return g_film.playing; }
int32_t klisha_seeking(void) { return g_film.seeking; }
int32_t klisha_waiting(void) { return g_film.waiting; }

void klisha_play(int32_t on) {
    @autoreleasepool { [g_film play:on]; }
}

void klisha_seek(double at) {
    @autoreleasepool { [g_film seek:at]; }
}

void klisha_loud(double volume) {
    if (g_volume == volume) return;
    g_volume = volume;
    [g_film loud:volume];
}

void klisha_speed(double speed) {
    g_speed = speed;
    [g_film speed:speed];
}

// Copies `s` into `out` and returns its length, or 0 when it is too long.
static int64_t hand_over(NSString *s, uint8_t *out, uint64_t room) {
    NSData *d = [s dataUsingEncoding:NSUTF8StringEncoding];
    if (!d || d.length > room) return 0;
    memcpy(out, d.bytes, d.length);
    return (int64_t)d.length;
}

int64_t klisha_why(uint8_t *out, uint64_t room) {
    @autoreleasepool {
        return hand_over(g_film.why ?: @"", out, room);
    }
}

// What the web says at `p`. The first call asks for it, and until it is there the answer is empty.
static NSData *asked(NSString *name) {
    static NSMutableDictionary<NSString *, NSData *> *all;
    if (!all || all.count > 40) all = [NSMutableDictionary new];
    NSData *known = all[name];
    if (known) return known;
    NSURL *at = [NSURL URLWithString:name];
    all[name] = [NSData data];
    if ([@[ @"https", @"http" ] containsObject:at.scheme.lowercaseString ?: @""]) fetch(at, ^(NSData *data, NSURL *from) { (void)from; if (data) all[name] = data; });
    return nil;
}

// The picture that comes out of the smoke, or none.
// The coloured tabs, six numbers for each, as `Coat` has them.
void klisha_coats(const double *p, uint64_t n, double beat) {
    @autoreleasepool {
        NSView *root = g_coats.superview;
        if (!root) return;
        NSSize s = root.bounds.size;
        NSRect f = NSMakeRect(0, root.isFlipped ? 5 : s.height - 35, s.width, 30);
        if (!NSEqualRects(f, g_coats.frame)) g_coats.frame = f;
        Coat list[64];
        int count = (int)MIN(n / 6, 64);
        for (int i = 0; i < count; i++, p += 6) list[i] = (Coat){ (int64_t)p[0], p[1], p[2], (Kind)p[3], p[4], (uint32_t)p[5] };
        [g_coats put:list count:count beat:beat];
    }
}

void klisha_dusk(int64_t tab, const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSString *name = text(p, n);
        [g_dusk picture:n ? asked(name) : nil named:name tab:tab];
    }
}

int64_t klisha_page(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSData *d = asked(text(p, n));
        if (!d.length || d.length > room) return 0;
        memcpy(out, d.bytes, d.length);
        return (int64_t)d.length;
    }
}

int64_t klisha_paste(uint8_t *out, uint64_t room) {
    @autoreleasepool {
        return hand_over([NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString], out, room);
    }
}

int64_t klisha_save(const uint8_t *f, uint64_t fn, const uint8_t *w, uint64_t wn, const uint8_t *n, uint64_t nn, uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSFileManager *files = NSFileManager.defaultManager;
        NSURL *folder = [files URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject;
        NSString *name = text(n, nn), *stem = name.stringByDeletingPathExtension;
        __block NSURL *to = [folder URLByAppendingPathComponent:name];
        NSURL *(^words)(void) = ^{ return [to.URLByDeletingPathExtension URLByAppendingPathExtension:@"srt"]; };
        for (int i = 2; [files fileExistsAtPath:to.path] || (wn && [files fileExistsAtPath:words().path]); i++) to = [folder URLByAppendingPathComponent:[NSString stringWithFormat:@"%@ (%d).mp4", stem, i]];
        if (![files copyItemAtURL:[NSURL fileURLWithPath:text(f, fn)] toURL:to error:nil]) return 0;
        if (wn && ![[NSData dataWithContentsOfFile:text(w, wn)] writeToURL:words() atomically:YES]) return 0;
        return hand_over(to.path, out, room);
    }
}

// Shows a file in the Finder, or the folder it was in when it is not there any more.
void klisha_reveal(const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSURL *file = [NSURL fileURLWithPath:text(p, n)];
        if ([file checkResourceIsReachableAndReturnError:nil]) [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[ file ]];
        else [NSWorkspace.sharedWorkspace openURL:file.URLByDeletingLastPathComponent];
    }
}

// Asks for a film on the disk.
int64_t klisha_choose(uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        NSMutableArray *kinds = [NSMutableArray arrayWithObject:UTTypeMovie];
        // The Mac does not count these among its films.
        for (NSString *end in @[ @"mkv", @"webm", @"flv", @"ogv" ]) [kinds addObject:[UTType typeWithFilenameExtension:end]];
        panel.allowedContentTypes = kinds;
        if ([panel runModal] != NSModalResponseOK) return 0;
        return hand_over(panel.URL.path, out, room);
    }
}

// What was dropped on the window waits here until it is asked for.
int64_t klisha_dropped(uint8_t *out, uint64_t room) {
    if (!g_dropped.count) return 0;
    @autoreleasepool {
        NSString *all = [g_dropped componentsJoinedByString:@"\n"];
        [g_dropped removeAllObjects];
        return hand_over(all, out, room);
    }
}
