// The film in a view above the Blood window's own view. Everything runs on the main thread.
// The loop of the app never empties the pool that this file is called in. Without one of its own in every function that touches
// the player, each film that was open would stay in memory.
#include <libproc.h>
#import "coat.h"
#import "dusk.h"
#import "film.h"
#import "hand.h"
#import "web.h"
#import <objc/runtime.h>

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

// Puts a film in its two places, under what is there, as loud and as fast as the last one.
static void put_in(KlishaFilm *film) {
    for (int i = 0; i < 2; i++) {
        CALayer *layer = i ? film.small : film.big, *place = (i ? g_small : g_view).layer;
        layer.autoresizingMask = kCALayerWidthSizable | kCALayerHeightSizable;
        layer.frame = place.bounds;
        [place insertSublayer:layer atIndex:0];
    }
    [film loud:g_volume];
    [film speed:g_speed];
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
    at_once(^{
        v.frame = f;
        layer.frame = v.bounds;
    });
}

// What Blood draws above all else: the bar on the film, the tabs, the popups.
static NSView *over_all(NSView *root) {
    for (NSView *v in root.subviews) if ([v isKindOfClass:NSClassFromString(@"UiOverlayMetalView")]) return v;
    return nil;
}

// The popup for an export as `view.blood` has it, and the small film in it, below its first row.
static const double EXPORT_W = 576, EXPORT_H = 240, ROW = 32, GAP = 12;
static const NSSize SMALL = {270, 152};

// The popup is drawn in a view that Blood lays over all others while something is in it, so the small film goes into that.
// Until then it waits behind the big one, for a film put in a new place takes a while to show its picture.
// The window's own view counts from the bottom, and that one from the top.
static void layout_small(NSView *root, NSSize s) {
    NSView *over = g_screen == 2 ? over_all(root) : nil;
    g_small.hidden = g_view.hidden;
    if (over && g_small.superview != over) [over addSubview:g_small];
    if (!over && g_small.superview != root) [root addSubview:g_small positioned:NSWindowBelow relativeTo:g_view];
    NSPoint at = over ? NSMakePoint(floor(s.width / 2) - EXPORT_W / 2, floor(s.height / 2) - EXPORT_H / 2 + ROW + GAP) : NSMakePoint(24, s.height - 48 - SMALL.height);
    put(g_small, g_film.small, (NSRect){at, SMALL});
}

static bool g_filled;   // whether the film alone fills the window, which fills the screen then

// These places are those that `view.blood` leaves free: `BESIDE` the film and below it, its `PAD`, and `ABOVE` it for the bar with
// the tabs, its `TOP`.
static const double ABOVE = 40, BESIDE = 8;

static void unveil(float opacity) {
    at_once(^{ g_film.big.opacity = g_film.small.opacity = opacity; });
}
static void drop_last(void) {
    at_once(^{ take_out(g_last); });
    g_last = nil;
}

// A new film shows its beginning first, and the place it was sent to a picture or two after it says that it is there.
// So it stays unseen until then.
static void take_over(void) {
    static double since;
    if (!g_film.fresh) return;
    double now = CACurrentMediaTime();
    bool there = g_film.state == BROKEN || (g_film.state == READY && g_film.big.contents && !g_film.seeking);
    if (!there) since = now;
    else if (now - since > 0.06 && g_screen) {
        g_film.fresh = false;
        g_lit = now;
        unveil(1);
        drop_last();
    }
}

// Whether a film was opened and does not show whole yet.
int32_t klisha_dim(void) { return g_film && g_film.state != BROKEN && g_dawn < 1; }

// A press of the middle button, which Blood does not hear of: from the top left of the window, until it is asked for.
static NSPoint g_middle;
static bool g_pressed;

static void hear_middle(NSWindow *w) {
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskOtherMouseUp handler:^NSEvent *(NSEvent *e) {
        if (e.window != w || e.buttonNumber != 2 || g_filled) return e;
        g_middle = NSMakePoint(e.locationInWindow.x, w.frame.size.height - e.locationInWindow.y);
        g_pressed = true;
        return nil;
    }];
}

// Tells a place, from the top left of the window, and how large the window is.
static void tell_spot(NSPoint at, double *out) {
    NSSize s = g_view.superview.bounds.size;
    out[0] = at.x; out[1] = at.y; out[2] = s.width; out[3] = s.height;
}
int32_t klisha_middle(double *out, uint64_t room) {
    bool was = g_pressed && room >= 4;
    if (was) tell_spot(g_middle, out);
    g_pressed = false;
    return was;
}
// Where the pointer is now.
void klisha_pointer(double *out, uint64_t room) {
    @autoreleasepool {
        NSPoint at = NSEvent.mouseLocation;
        NSRect f = g_view.window.frame;
        if (room >= 4) tell_spot(NSMakePoint(at.x - f.origin.x, NSMaxY(f) - at.y), out);
    }
}

// While the Mac resizes a window it keeps every event to itself, and Blood draws nothing until the button is let go.
// So a press on an edge is taken here, before the Mac sees it, and the window follows the pointer from then on.
static const double EDGE = 5, CORNER = 16;  // how far into the window they reach, and a corner along each side

// Which edges a place in a window is on: -1 is left or bottom, 1 is right or top.
static bool on_edge(NSPoint p, NSSize s, int *across, int *up) {
    double x = MIN(p.x, s.width - p.x), y = MIN(p.y, s.height - p.y);
    // A corner is cut off slanted, so that it does not cover what lies beside its round.
    bool corner = x < CORNER && y < CORNER && (x + y < CORNER + 4 || MIN(x, y) < EDGE);
    *across = corner || x < EDGE ? (p.x < s.width / 2 ? -1 : 1) : 0;
    *up = corner || y < EDGE ? (p.y < s.height / 2 ? -1 : 1) : 0;
    return *across || *up;
}

// Lies where the window can be made larger and smaller, and gets the presses there.
@interface KlishaEdges : NSView
@end
@implementation KlishaEdges
- (NSView *)hitTest:(NSPoint)p {
    int across, up;
    return on_edge([self convertPoint:p fromView:self.superview], self.bounds.size, &across, &up) ? self : nil;
}
- (void)resetCursorRects {
    NSSize s = self.bounds.size;
    double w = s.width - 2 * CORNER, h = s.height - 2 * CORNER;
    if (w < 0 || h < 0) return;
    struct { NSRect at; NSCursorFrameResizePosition where; } all[] = {
        {{{0, CORNER}, {EDGE, h}}, NSCursorFrameResizePositionLeft}, {{{s.width - EDGE, CORNER}, {EDGE, h}}, NSCursorFrameResizePositionRight},
        {{{CORNER, 0}, {w, EDGE}}, NSCursorFrameResizePositionBottom}, {{{CORNER, s.height - EDGE}, {w, EDGE}}, NSCursorFrameResizePositionTop},
        {{{0, 0}, {CORNER, CORNER}}, NSCursorFrameResizePositionBottomLeft}, {{{s.width - CORNER, 0}, {CORNER, CORNER}}, NSCursorFrameResizePositionBottomRight},
        {{{0, s.height - CORNER}, {CORNER, CORNER}}, NSCursorFrameResizePositionTopLeft}, {{{s.width - CORNER, s.height - CORNER}, {CORNER, CORNER}}, NSCursorFrameResizePositionTopRight},
    };
    for (size_t i = 0; i < sizeof all / sizeof *all; i++)
        [self addCursorRect:all[i].at cursor:[NSCursor frameResizeCursorFromPosition:all[i].where inDirections:NSCursorFrameResizeDirectionsAll]];
}
@end

static KlishaEdges *g_edges;

// Blood's tabs and popups are a view that it puts on top again whenever it draws and finds another there, and that is seen as
// a flicker. So the edges lie under it, and it lets them have what is theirs.
static NSView *(*g_over_hit)(id, SEL, NSPoint);

static NSView *over_hit(id me, SEL cmd, NSPoint p) {
    if (!g_edges.hidden && [g_edges hitTest:p]) return nil;
    return g_over_hit(me, cmd, p);
}

static void let_edges_through(void) {
    Method m = class_getInstanceMethod(objc_getClass("UiOverlayMetalView"), @selector(hitTest:));
    g_over_hit = (void *)method_setImplementation(m, (IMP)over_hit);
}
static struct { int across, up; NSPoint from; NSRect was; } g_pull;  // the edges that are held, and where all was then

// Only the edges that are held move, no further than the menu bar and the least size.
static void follow(void) {
    if (!g_pull.across && !g_pull.up) return;
    if (!(NSEvent.pressedMouseButtons & 1)) { g_pull.across = g_pull.up = 0; return; }
    NSWindow *w = g_view.window;
    NSPoint at = NSEvent.mouseLocation;
    NSRect f = g_pull.was;
    NSSize least = [w frameRectForContentRect:(NSRect){NSZeroPoint, w.contentMinSize}].size;
    double dx = at.x - g_pull.from.x, dy = at.y - g_pull.from.y;
    if (g_pull.across) f.size.width = MAX(least.width, round(f.size.width + g_pull.across * dx));
    if (g_pull.up) {
        double most = g_pull.up > 0 ? NSMaxY((w.screen ?: NSScreen.mainScreen).visibleFrame) - f.origin.y : INFINITY;
        f.size.height = MAX(least.height, MIN(most, round(f.size.height + g_pull.up * dy)));
    }
    if (g_pull.across < 0) f.origin.x = NSMaxX(g_pull.was) - f.size.width;
    if (g_pull.up < 0) f.origin.y = NSMaxY(g_pull.was) - f.size.height;
    // Not drawn here: the new size and the next picture of the window are to show together.
    if (!NSEqualRects(f, w.frame)) [w setFrame:f display:NO];
}

static bool whole(NSWindow *w) { return w.styleMask & NSWindowStyleMaskFullScreen; }

static void hear_edges(NSWindow *w) {
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp handler:^NSEvent *(NSEvent *e) {
        if (e.window != w || whole(w)) return e;
        if (e.type == NSEventTypeLeftMouseDown) {
            if (!on_edge(e.locationInWindow, w.frame.size, &g_pull.across, &g_pull.up)) return e;
            g_pull.from = [w convertPointToScreen:e.locationInWindow];
            g_pull.was = w.frame;
            return nil;
        }
        if (!g_pull.across && !g_pull.up) return e;
        follow();
        if (e.type == NSEventTypeLeftMouseUp) g_pull.across = g_pull.up = 0;
        return nil;
    }];
}

// Whether the button of the mouse is down over the window, with nothing between them.
int32_t klisha_held(void) {
    @autoreleasepool {
        NSWindow *w = g_view.window;
        return w && NSEvent.pressedMouseButtons & 1 && [NSWindow windowNumberAtPoint:NSEvent.mouseLocation belowWindowWithWindowNumber:0] == w.windowNumber;
    }
}

// The window goes with the pointer that holds a tab, as if it held the bar.
void klisha_carry(void) {
    @autoreleasepool {
        NSWindow *w = g_view.window;
        NSEvent *(^press)(NSEventType, NSPoint) = ^(NSEventType type, NSPoint at) {
            return [NSEvent mouseEventWithType:type location:at modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
        };
        [w performWindowDragWithEvent:press(NSEventTypeLeftMouseDown, [w convertPointFromScreen:NSEvent.mouseLocation])];
        // The Mac keeps the end of this to itself. Blood hears that the tab was let go of somewhere else, which is no press.
        [NSApp postEvent:press(NSEventTypeLeftMouseUp, NSMakePoint(-100, -100)) atStart:NO];
    }
}

// The Mac's full screen, and back.
void klisha_fill(void) {
    @autoreleasepool { [g_view.window toggleFullScreen:nil]; }
}
int32_t klisha_whole(void) { return whole(g_view.window); }

int32_t klisha_space(void) { return CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, 49); }

// How long the pointer rests before what lies on the film goes away, in seconds.
static const double REST = 2.5;

static double g_came;  // when the app became the active one

// Whether the film plays and the pointer has rested for that long. Coming back from another app counts as moving it.
int32_t klisha_alone(void) {
    // The Mac tells of a move only half a second later, so where the pointer is gets compared here.
    static NSPoint was;
    static double moved;
    NSPoint at = NSEvent.mouseLocation;
    double now = CACurrentMediaTime();
    if (!NSEqualPoints(at, was) || NSEvent.pressedMouseButtons) moved = now;
    was = at;
    if (!g_film.playing || now - g_came < REST || now - moved < REST) return 0;
    static const CGEventType kinds[] = {kCGEventMouseMoved, kCGEventLeftMouseDragged, kCGEventLeftMouseUp, kCGEventLeftMouseDown};
    for (int i = 0; i < 4; i++) if (CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kinds[i]) < REST) return 0;
    return 1;
}

// Whether the pointer is over the film, and over no other window there.
static bool over_film(void) {
    NSWindow *w = g_view.window;
    NSPoint at = NSEvent.mouseLocation;
    return w && NSPointInRect([g_view convertPoint:[w convertPointFromScreen:at] fromView:nil], g_view.bounds)
        && [NSWindow windowNumberAtPoint:at belowWindowWithWindowNumber:0] == w.windowNumber;
}
int32_t klisha_over(void) {
    @autoreleasepool { return over_film(); }
}

// Hides the pointer over the film. The Mac shows it again by itself when it moves, so it is told only once. In another app it is
// not ours to hide.
void klisha_hush(int32_t on) {
    static bool hushed;
    @autoreleasepool {
        bool hush = on && NSApp.isActive && !g_view.hidden && over_film();
        if (hush != hushed) [NSCursor setHiddenUntilMouseMoves:hush];
        hushed = hush;
    }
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
        CGImageRef part = klisha_picture(text(sheet, sn), text(h, hn), col, row, cols, tall);
        at_once(^{
            view.frame = NSMakeRect(left, root.bounds.size.height - foot - high, w, high);
            view.layer.contents = (__bridge id)part;
        });
        CGImageRelease(part);
        if (view.superview != over) [over addSubview:view];
    }
}

// Films and links wait here until they are asked for.
static NSMutableArray<NSString *> *g_dropped;
static bool g_opened;  // whether the window has to come to the front for them

static void bring(NSString *what) {
    if (!g_dropped) g_dropped = [NSMutableArray array];
    [g_dropped addObject:what];
}

// The Finder opens films with the app, and a browser `klisha://open?url=` with a link. Any page can do that, so only what is on
// the web is taken from there, and never a file.
static void open_urls(id me, SEL cmd, NSApplication *app, NSArray<NSURL *> *all) {
    (void)me; (void)cmd; (void)app;
    for (NSURL *u in all) {
        if (u.isFileURL) { bring(u.path); continue; }
        for (NSURLQueryItem *item in [NSURLComponents componentsWithURL:u resolvingAgainstBaseURL:NO].queryItems) {
            NSURL *film = [item.name isEqual:@"url"] && item.value ? [NSURL URLWithString:item.value] : nil;
            if (film.host.length && [@[ @"https", @"http" ] containsObject:film.scheme.lowercaseString ?: @""]) bring(film.absoluteString);
        }
    }
    g_opened = true;
}

// A window that is shown before the Mac has made the app the active one stays under those of the others.
static void come_forward(NSWindow *w) {
    if (!g_opened || !w) return;
    g_opened = false;
    if (w.isMiniaturized) [w deminiaturize:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [w orderFrontRegardless];
    [w makeKeyWindow];
}

// Before the app starts, for what it was started with is told at once. The class is Blood's.
__attribute__((constructor)) static void take_urls(void) {
    class_addMethod(objc_getClass("UiAppDelegate"), @selector(application:openURLs:), (IMP)open_urls, "v@:@@");
}

// Both can also be dropped anywhere on the window. It asks its delegate about them.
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
    for (NSURL *u in carried(drag)) bring(u.isFileURL ? u.path : u.absoluteString);
    return YES;
}

static void take_drops(NSWindow *w) {
    Class c = [w.delegate class];
    NSString *drag = [NSString stringWithFormat:@"%s@:@", @encode(NSDragOperation)], *drop = [NSString stringWithFormat:@"%s@:@", @encode(BOOL)];
    class_addMethod(c, @selector(draggingExited:), (IMP)drag_leaves, "v@:@");
    class_addMethod(c, @selector(draggingEnded:), (IMP)drag_leaves, "v@:@");
    class_addMethod(c, @selector(draggingEntered:), (IMP)drag_enters, drag.UTF8String);
    class_addMethod(c, @selector(performDragOperation:), (IMP)drag_ends, drop.UTF8String);
    [w registerForDraggedTypes:@[ NSPasteboardTypeFileURL, NSPasteboardTypeURL ]];
}

static void set_up(NSWindow *w) {
    hear_edges(w);
    hear_middle(w);
    take_drops(w);
    // The window asks what its delegate can do only when it gets one.
    id boss = w.delegate;
    w.delegate = nil;
    w.delegate = boss;
    // The tabs lie on the Mac's bar, which has the colour of the window.
    w.toolbarStyle = NSWindowToolbarStyleUnifiedCompact;
    w.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    // While the Mac takes the window to the full screen or back, what Blood drew last is of the other size, so that goes unseen.
    static const struct { NSString *__unsafe_unretained name; bool seen; } turns[] = {
        {@"NSWindowWillEnterFullScreenNotification", false}, {@"NSWindowDidEnterFullScreenNotification", true},
        {@"NSWindowWillExitFullScreenNotification", false}, {@"NSWindowDidExitFullScreenNotification", true},
        {@"BloodUiWindowDidFailToEnterFullScreenNotification", true}, {@"BloodUiWindowDidFailToExitFullScreenNotification", true},
    };
    for (size_t i = 0; i < sizeof turns / sizeof *turns; i++) {
        bool seen = turns[i].seen;
        [NSNotificationCenter.defaultCenter addObserverForName:turns[i].name object:w queue:nil usingBlock:^(NSNotification *n) {
            (void)n;
            at_once(^{ over_all(w.contentView).layer.opacity = seen; });
        }];
    }
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) { (void)n; g_came = CACurrentMediaTime(); }];
    // What shows for a moment where the window is larger than its last picture is as dark as the rest.
    for (NSView *v in w.contentView.subviews)
        if (v.class == NSView.class && v.layer.backgroundColor) v.layer.backgroundColor = [NSColor colorWithSRGBRed:10 / 255.0 green:10 / 255.0 blue:10 / 255.0 alpha:1].CGColor;
    // Where it was the last time.
    [w setFrameAutosaveName:@"Klisha"];
}

static void layout(void) {
    take_over();
    NSView *root = g_view.superview;
    if (!root) return;
    NSSize s = root.bounds.size;
    g_view.hidden = g_screen == 0 || !(g_film || g_last) || g_film.state == BROKEN;  // what went wrong is written below
    layout_small(root, s);
    g_edges.hidden = whole(g_view.window);
    // Its edges have to be those of the window: past them it takes every press for its own.
    if (!NSEqualRects(g_edges.frame, root.bounds)) g_edges.frame = root.bounds;
    double h = MAX(1, s.height - ABOVE - BESIDE);
    put(g_view, g_film.big, g_filled ? root.bounds : NSMakeRect(BESIDE, BESIDE, MAX(1, s.width - 2 * BESIDE), h));
    [g_film fit:[root convertSizeToBacking:g_view.frame.size] on:g_view.window.screen];
    g_view.layer.cornerRadius = g_filled ? 0 : 8;
    if (!NSEqualRects(g_dusk.frame, g_view.frame)) g_dusk.frame = g_view.frame;
    g_dusk.layer.cornerRadius = g_view.layer.cornerRadius;
    if (g_dawn < 1 && !g_film.fresh) g_dawn = MIN(1, (CACurrentMediaTime() - g_lit) / DAWN);
    // Where no film is open it is the ground of the window. It goes on by itself between two calls.
    [g_dusk dawn:g_screen && g_dawn > 0 ? g_lit : 0];
    [g_dusk show:!g_screen || klisha_dim()];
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
        g_edges = [[KlishaEdges alloc] initWithFrame:NSZeroRect];
        g_edges.autoresizingMask = g_view.autoresizingMask;
        [w.contentView addSubview:g_edges positioned:NSWindowAbove relativeTo:g_coats];
        let_edges_through();
        set_up(w);
        return;
    }
}

void klisha_place(int32_t screen) {
    @autoreleasepool {
        g_screen = screen;
        g_filled = screen == 3;
        attach();
        come_forward(g_view.window);
        follow();
        layout();
    }
}

// Asks whether to end the app while something is being exported.
int32_t klisha_sure(void) {
    @autoreleasepool {
        NSAlert *ask = [NSAlert new];
        ask.messageText = @"Stop the export and quit?";
        [ask addButtonWithTitle:@"Quit"].hasDestructiveAction = YES;
        [ask addButtonWithTitle:@"Cancel"];
        return [ask runModal] == NSAlertFirstButtonReturn;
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
        if (g_film.state == READY) { [g_film rest:true]; g_films[@(g_tab)] = g_film; } else [g_film close];
        g_film = g_films[@(tab)];
        [g_film rest:false];
        [g_films removeObjectForKey:@(tab)];
        g_tab = tab;
        put_in(g_film);
        g_dawn = g_film.fresh ? 0 : 1;
        [CATransaction commit];
    }
}

// What a program and all that it started take, in bytes.
static double memory_of(pid_t pid) {
    struct rusage_info_v4 r;
    double all = proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&r) ? 0 : r.ri_phys_footprint;
    pid_t some[64];
    int n = proc_listchildpids(pid, some, sizeof some);
    for (int i = 0; i < MIN(n, 64); i++) all += memory_of(some[i]);
    return all;
}

double klisha_memory(int64_t tab, int64_t pid) {
    @autoreleasepool {
        double film = tab == g_tab ? g_film.memory + g_last.memory : g_films[@(tab)].memory;
        return film + (pid > 0 ? memory_of((pid_t)pid) : 0);
    }
}

void klisha_forget(int64_t tab) {
    if (tab == g_tab) { klisha_close(); return; }
    @autoreleasepool {
        [g_films[@(tab)] close];
        [g_films removeObjectForKey:@(tab)];
    }
}

int32_t klisha_open(const uint8_t *v, uint64_t vn, const uint8_t *a, uint64_t an, const uint8_t *h, uint64_t hn, double ready_at, double length, const double *cuts, uint64_t cn) {
    @autoreleasepool {
        attach();
        NSString *video = text(v, vn), *audio = text(a, an);
        NSMutableString *source = [NSMutableString stringWithFormat:@"%@ %@", video, audio];
        for (uint64_t i = 0; i < cn; i++) [source appendFormat:@" %f", cuts[i]];
        if ([source isEqual:g_film.source] && g_film.state != BROKEN) return 0;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        // One that never came to show gives way.
        if (g_last) take_out(g_film); else g_last = g_film;
        if (!g_last) g_dawn = 0;
        [g_film close];
        NSArray *headers = [[text(h, hn) componentsSeparatedByString:@"\r\n"] filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"length > 0"]];
        g_film = [[KlishaFilm alloc] initWithVideo:video audio:audio headers:headers source:source readyAt:ready_at length:length cuts:cuts count:(int)(cn / 2)];
        put_in(g_film);
        unveil(0);
        layout();
        [CATransaction commit];
        return 1;
    }
}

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

// The parts of the film that are there, two numbers for each. Returns how many.
int32_t klisha_loaded(double *out, uint64_t room) { return [g_film parts:(double (*)[2])out room:(int)(room / 2)]; }

void klisha_loud(double volume) {
    if (g_volume == volume) return;
    g_volume = volume;
    [g_film loud:volume];
}

void klisha_speed(double speed) {
    if (g_speed == speed) return;
    g_speed = speed;
    [g_film speed:speed];
}

int64_t klisha_why(uint8_t *out, uint64_t room) {
    @autoreleasepool { return hand_over(g_film.why, out, room); }
}

// The coloured tabs, six numbers for each, as `Coat` has them.
void klisha_coats(const double *p, uint64_t n, double beat) {
    @autoreleasepool {
        NSView *root = g_coats.superview;
        if (!root) return;
        NSSize s = root.bounds.size;
        NSRect f = NSMakeRect(0, s.height - 35, s.width, 30);
        if (!NSEqualRects(f, g_coats.frame)) g_coats.frame = f;
        Coat list[MOST];
        int count = (int)MIN(n / 6, MOST);
        for (int i = 0; i < count; i++, p += 6) list[i] = (Coat){ (int64_t)p[0], p[1], p[2], (Kind)p[3], p[4], (uint32_t)p[5] };
        [g_coats put:list count:count beat:beat];
    }
}

// The picture that comes out of the smoke, or none.
void klisha_dusk(int64_t tab, const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSString *name = text(p, n);
        [g_dusk picture:n ? klisha_asked(name) : nil named:name tab:tab];
    }
}

// What was dropped on the window waits here until it is asked for.
int32_t klisha_pass(const uint8_t *link, uint64_t n) { (void)link; (void)n; return 0; }
int64_t klisha_dropped(uint8_t *out, uint64_t room) {
    if (!g_dropped.count) return 0;
    @autoreleasepool {
        NSString *all = [g_dropped componentsJoinedByString:@"\n"];
        [g_dropped removeAllObjects];
        return hand_over(all, out, room);
    }
}
