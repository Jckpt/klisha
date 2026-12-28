#define GL_SILENCE_DEPRECATION
#import "film.h"
#import <IOSurface/IOSurface.h>
#import <OpenGL/CGLIOSurface.h>
#import <OpenGL/OpenGL.h>
#import <OpenGL/gl3.h>
#import <QuartzCore/QuartzCore.h>
#include <dlfcn.h>
#include <os/lock.h>
#include "../mpv/client.h"
#include "../mpv/render_gl.h"

// libmpv is where Homebrew puts it, like yt-dlp and ffmpeg, which are not a part of the app either.
#define FUNCTIONS(X) \
    X(create) X(set_option_string) X(request_log_messages) X(initialize) X(error_string) X(observe_property) \
    X(set_wakeup_callback) X(command_async) X(set_property_async) X(get_property_async) X(wait_event) X(terminate_destroy) \
    X(render_context_create) X(render_context_set_update_callback) X(render_context_free) \
    X(render_context_update) X(render_context_render) X(render_context_report_swap)
#define FIELD(name) __typeof__(&mpv_##name) name;
#define FIND(name) mpv.name = (__typeof__(mpv.name))dlsym(lib, "mpv_" #name);
static struct { FUNCTIONS(FIELD) } mpv;

// What went wrong, or `nil`.
static NSString *load_mpv(void) {
    if (mpv.create) return nil;
    void *lib = dlopen("/opt/homebrew/lib/libmpv.2.dylib", RTLD_NOW);
    if (!lib) return @(dlerror());
    FUNCTIONS(FIND)
    return nil;
}

enum { DURATION = 1, TIME, ENDED, STARVED, WIDTH, HEIGHT, RATE, CACHE };
// One is on the screen, one on its way there and one was drawn last. The other is for the next picture.
enum { SURFACES = 4 };

// A film from the web is given to mpv as a line of pieces: first the whole film, then once more what is left of it without the
// parts to pass over. It plays the second, and so loads past those parts by itself. The first is for who goes into one by hand.
// Without such parts the film is the only piece.
typedef struct { double line, film, end; } Piece;  // where it begins on the line, and from where to where it goes in the film
enum { PIECES = 64, PARTS = 16 };

// How much of a film from the web is kept in memory ahead and behind, as mpv does by itself, and in a tab that does not show.
#define AHEAD "150MiB"
#define BEHIND "50MiB"
#define RESTING "1MiB"

// What mpv, its decoder and its sound take beside what can be counted, in bytes, as measured: while a film shows, and at rest.
static const double SHOWS = 55e6, RESTS = 9e6;

// mpv times its work on the graphics card, and nobody reads it. On a Mac each time sends the work off in one more part, which costs
// the processor a seventh more for a film.
static void no_begin(GLenum what, GLuint query) { (void)what; (void)query; }
static void no_end(GLenum what) { (void)what; }

static void *gl_function(void *ctx, const char *name) {
    (void)ctx;
    if (!strcmp(name, "glBeginQuery")) return (void *)no_begin;
    if (!strcmp(name, "glEndQuery")) return (void *)no_end;
    return dlsym(RTLD_DEFAULT, name);
}

@implementation KlishaFilm {
    mpv_handle *_mpv;
    dispatch_queue_t _painter;
    NSMutableArray<NSString *> *_said;
    id _awake;
    double _wanted, _target;  // the newest jump not yet begun, and where the one under way will land, or -1
    double _at, _rate;
    bool _follows;            // the place is where the film is, and not where it was sent
    bool _starved, _rests, _asked;  // whether mpv was asked for `_cached`
    double _cached;           // how much of the film is in memory, in bytes
    _Atomic(size_t) _painted;  // how large its surfaces are together, in bytes
    Piece _pieces[PIECES];
    int _pieces_n, _parts_n;
    double _length, _parts[PARTS][2];
    NSScreen *_screen;
    CADisplayLink *_turns;  // tells mpv of each turn of the screen while the film plays
    os_unfair_lock _free;   // held while `_render` is told of one or goes away
    // Only for the painter.
    mpv_render_context *_render;
    CGLContextObj _gl;
    IOSurfaceRef _surfaces[SURFACES];
    GLuint _textures[SURFACES], _frames[SURFACES];
    NSSize _drawn, _room, _shape;
    bool _careful;                     // whether mpv enlarges with care
    uint64_t _count, _used[SURFACES];  // which picture each surface holds
}

static void has_news(void *film) {
    KlishaFilm *f = (__bridge KlishaFilm *)film;
    dispatch_async(dispatch_get_main_queue(), ^{ [f listen]; });
}

// Where the turns of the screen come in, apart from the main thread, which may be late.
static NSRunLoop *turns(void) {
    static NSRunLoop *loop;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        dispatch_semaphore_t there = dispatch_semaphore_create(0);
        NSThread *t = [[NSThread alloc] initWithBlock:^{
            loop = NSRunLoop.currentRunLoop;
            [loop addPort:NSPort.port forMode:NSDefaultRunLoopMode];
            dispatch_semaphore_signal(there);
            [loop run];
        }];
        t.name = @"com.jckpt.klisha.turns";
        t.qualityOfService = NSQualityOfServiceUserInteractive;
        [t start];
        dispatch_semaphore_wait(there, DISPATCH_TIME_FOREVER);
    });
    return loop;
}

static void has_picture(void *film) {
    KlishaFilm *f = (__bridge KlishaFilm *)film;
    dispatch_async(f->_painter, ^{ [f draw:false]; });
}

- (instancetype)initWithVideo:(NSString *)video audio:(NSString *)audio headers:(NSArray<NSString *> *)headers source:(NSString *)source readyAt:(double)readyAt length:(double)length cuts:(const double *)cuts count:(int)count {
    self = [super init];
    _length = length;
    [self divide:cuts count:count];
    bool web = [video hasPrefix:@"http"];
    _source = source;
    _state = LOADING;
    _wanted = _target = -1;
    _fresh = true;
    _said = [NSMutableArray array];
    _painter = dispatch_queue_create("com.jckpt.klisha.film", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    _big = [CALayer layer];
    _small = [CALayer layer];
    _big.contentsGravity = _small.contentsGravity = kCAGravityResizeAspect;

    NSString *missing = load_mpv();
    if (missing) { [self fail:missing]; return self; }
    _mpv = mpv.create();
    const char *options[][2] = {
        {"config", "no"}, {"ytdl", "no"}, {"vo", "libmpv"}, {"video-sync", "display-vdrop"}, {"hwdec", "videotoolbox"}, {"pause", "yes"}, {"keep-open", "yes"},
        {"hr-seek", "yes"}, {"sid", "no"}, {"osd-level", "0"}, {"input-media-keys", "no"}, {"audio-client-name", "Klisha"}, {"target-prim", "bt.709"},
        // What changes the speed of the sound stays in, for putting it in and taking it out clicks. And sound that is already on its
        // way plays on at the old speed, while the picture has the new one, so little is.
        {"af", "scaletempo2"}, {"audio-buffer", "0.05"},
        // Its own scripts, for windows that it draws itself.
        {"load-stats-overlay", "no"}, {"load-console", "no"}, {"load-select", "no"}, {"load-positioning", "no"}, {"load-commands", "no"}, {"load-context-menu", "no"},
        // Nor the subtitles that lie next to a film, for which it goes through the whole folder.
        {"autoload-files", "no"},
        // YouTube slows one long request to a crawl, but not many short ones.
        {"curl-max-request-size", "4000000"},
        {"cache", web ? "yes" : "auto"}, {"demuxer-max-bytes", AHEAD}, {"demuxer-max-back-bytes", BEHIND}, {"demuxer-donate-buffer", "no"},
        // The decoder is a part of the chip, so more threads only wait for each other.
        {"hwdec-threads", "1"},
        // The work goes off once for each picture, before mpv waits for the time to show it, or it would come late.
        {"opengl-early-flush", "yes"},
        // Without pictures in between, which take most for a large film, see `draw:`.
        {"gpu-dumb-mode", "yes"},
        // Half as large as the usual ones, which take 50 MB each for a film as large as the screen.
        {"fbo-format", "rgb10_a2"},
    };
    for (size_t i = 0; i < sizeof options / sizeof *options; i++) mpv.set_option_string(_mpv, options[i][0], options[i][1]);
    if (_pieces_n > 1) mpv.set_option_string(_mpv, "start", [NSString stringWithFormat:@"%.6f", _pieces[1].line].UTF8String);
    mpv.request_log_messages(_mpv, "error");
    int bad = mpv.initialize(_mpv);
    if (!bad) dispatch_sync(_painter, ^{ [self setUp:self->_mpv]; });
    if (bad || !_render) { [self fail:bad ? @(mpv.error_string(bad)) : @"mpv: no OpenGL"]; return self; }

    mpv.observe_property(_mpv, DURATION, "duration", MPV_FORMAT_DOUBLE);
    mpv.observe_property(_mpv, TIME, "time-pos", MPV_FORMAT_DOUBLE);
    mpv.observe_property(_mpv, ENDED, "eof-reached", MPV_FORMAT_FLAG);
    mpv.observe_property(_mpv, STARVED, "paused-for-cache", MPV_FORMAT_FLAG);
    mpv.observe_property(_mpv, WIDTH, "dwidth", MPV_FORMAT_DOUBLE);
    mpv.observe_property(_mpv, HEIGHT, "dheight", MPV_FORMAT_DOUBLE);
    mpv.observe_property(_mpv, RATE, "container-fps", MPV_FORMAT_DOUBLE);
    if (web) mpv.observe_property(_mpv, CACHE, "demuxer-cache-state", MPV_FORMAT_NODE);
    mpv.set_wakeup_callback(_mpv, has_news, (__bridge void *)self);
    for (NSString *line in headers) [self tell:@[ @"change-list", @"http-header-fields", @"append", line ]];
    if (web) video = [@"edl://" stringByAppendingString:[self line:video]];
    // Its sound shares the memory of the picture then.
    if (audio.length) video = [video stringByAppendingFormat:@";!new_stream;%@", [self line:audio]];
    // YouTube gives nothing out before the time it tells, which is as long as its ads. mpv's own script for yt-dlp waits too.
    double wait = readyAt - NSDate.date.timeIntervalSince1970;
    if (wait <= 0) [self tell:@[ @"loadfile", video ]];
    else dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [self tell:@[ @"loadfile", video ]]; });
    return self;
}

- (void)divide:(const double *)cuts count:(int)count {
    _pieces[0] = (Piece){0, 0, INFINITY};
    _pieces_n = 1;
    if (!count) return;
    // It may be a little longer than its site says.
    double line = _pieces[0].end = ceil(_length) + 2, film = 0;
    for (int i = 0; i <= count && _pieces_n < PIECES; i++) {
        double end = i < count && _pieces_n < PIECES - 1 ? cuts[2 * i] : INFINITY;
        if (end - film > 0.05 && film < _length - 1) { _pieces[_pieces_n++] = (Piece){line, film, end}; line += end - film; }
        if (i < count) film = cuts[2 * i + 1];
    }
}

// All pieces of what lies at `url`, as mpv reads them.
- (NSString *)line:(NSString *)url {
    NSMutableArray *all = [NSMutableArray array];
    for (int i = 0; i < _pieces_n; i++) {
        Piece p = _pieces[i];
        NSString *one = [NSString stringWithFormat:@"%%%lu%%%@,%.6f", strlen(url.UTF8String), url, p.film];
        [all addObject:isinf(p.end) ? one : [one stringByAppendingFormat:@",%.6f", p.end - p.film]];
    }
    return [all componentsJoinedByString:@";"];
}

// The piece that has a place of the film: one that plays, or else the whole of it.
- (Piece)pieceAt:(double)film {
    for (int i = 1; i < _pieces_n; i++) if (film >= _pieces[i].film && film < _pieces[i].end) return _pieces[i];
    return _pieces[0];
}

// The place in the film of one on the line.
- (double)film:(double)line {
    int i = _pieces_n - 1;
    while (i > 0 && line < _pieces[i].line - 0.001) i--;
    return line - _pieces[i].line + _pieces[i].film;
}

- (void)tell:(NSArray<NSString *> *)words {
    const char *all[8] = {0};
    for (NSUInteger i = 0; i < words.count; i++) all[i] = words[i].UTF8String;
    if (_mpv) mpv.command_async(_mpv, 0, all);
}

- (void)set:(const char *)name to:(double)value {
    if (_mpv) mpv.set_property_async(_mpv, 0, name, MPV_FORMAT_DOUBLE, &value);
}

- (void)fail:(NSString *)why {
    [_said addObject:why];
    _why = [_said componentsJoinedByString:@" "];
    _state = BROKEN;
    [self play:false];
}

- (void)listen {
    while (_mpv) {
        mpv_event *e = mpv.wait_event(_mpv, 0);
        switch (e->event_id) {
            case MPV_EVENT_NONE: return;
            case MPV_EVENT_PLAYBACK_RESTART:
                // Its picture is ready, at the beginning or where it was sent.
                if (_state == LOADING) _state = READY;
                _target = -1;
                [self jump];
                break;
            case MPV_EVENT_GET_PROPERTY_REPLY: {
                const mpv_node *bytes = e->error < 0 ? NULL : entry(((mpv_event_property *)e->data)->data, "total-bytes");
                _cached = bytes && bytes->format == MPV_FORMAT_INT64 ? bytes->u.int64 : 0;
                _asked = false;
                break;
            }
            case MPV_EVENT_COMMAND_REPLY:
                if (e->error < 0 && _target >= 0) { _target = -1; [self jump]; }
                break;
            case MPV_EVENT_END_FILE: {
                mpv_event_end_file *end = e->data;
                if (end->reason == MPV_END_FILE_REASON_ERROR) [self fail:@(mpv.error_string(end->error))];
                break;
            }
            case MPV_EVENT_LOG_MESSAGE:
                [_said addObject:[@(((mpv_event_log_message *)e->data)->text) stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet]];
                if (_said.count > 3) [_said removeObjectAtIndex:0];
                break;
            case MPV_EVENT_PROPERTY_CHANGE: {
                mpv_event_property *p = e->data;
                if (p->format == MPV_FORMAT_DOUBLE) [self learn:e->reply_userdata number:*(double *)p->data];
                else if (p->format == MPV_FORMAT_FLAG) [self learn:e->reply_userdata number:*(int *)p->data];
                else if (p->format == MPV_FORMAT_NODE) [self learnParts:p->data];
                break;
            }
            default: break;
        }
    }
}

- (void)learn:(uint64_t)what number:(double)x {
    switch (what) {
        case DURATION: _duration = isinf(_pieces[_pieces_n - 1].end) ? [self film:x] : _length; break;
        case TIME: if (_follows && !self.seeking) _at = [self film:x]; break;
        case STARVED: _starved = x; break;
        case RATE: _rate = x; break;
        case ENDED:
            // It has paused by itself.
            if (x && _playing && !self.seeking) { [self play:false]; _follows = false; _at = _duration; }
            break;
        case WIDTH: case HEIGHT: {
            if (what == WIDTH) _size.width = x; else _size.height = x;
            NSSize shape = _size;
            dispatch_async(_painter, ^{ self->_shape = shape; [self draw:true]; });
            break;
        }
    }
}

static const mpv_node *entry(const mpv_node *map, const char *key) {
    if (map->format == MPV_FORMAT_NODE_MAP)
        for (int i = 0; i < map->u.list->num; i++) if (!strcmp(map->u.list->keys[i], key)) return &map->u.list->values[i];
    return NULL;
}

- (void)learnParts:(const mpv_node *)cache {
    _parts_n = 0;
    const mpv_node *all = entry(cache, "seekable-ranges");
    if (!all || all->format != MPV_FORMAT_NODE_ARRAY) return;
    for (int i = 0; i < all->u.list->num; i++) {
        const mpv_node *from = entry(&all->u.list->values[i], "start"), *to = entry(&all->u.list->values[i], "end");
        if (!from || !to || from->format != MPV_FORMAT_DOUBLE || to->format != MPV_FORMAT_DOUBLE) continue;
        for (int k = 0; k < _pieces_n && _parts_n < PARTS; k++) {
            Piece p = _pieces[k];
            double a = MAX(from->u.double_ - p.line + p.film, p.film), b = MIN(to->u.double_ - p.line + p.film, p.end);
            if (b > a) { _parts[_parts_n][0] = a; _parts[_parts_n++][1] = b; }
        }
    }
}

- (int)parts:(double (*)[2])out room:(int)room {
    int n = MIN(_parts_n, room);
    memcpy(out, _parts, n * sizeof *out);
    return n;
}

// mpv says how much it has only when it is asked, so the next look knows what there is now.
- (double)memory {
    if (!_mpv) return 0;
    if (!_asked) _asked = mpv.get_property_async(_mpv, 0, "demuxer-cache-state", MPV_FORMAT_NODE) >= 0;
    return _cached + _painted + (_rests ? RESTS : SHOWS);
}

- (bool)seeking { return _wanted >= 0 || _target >= 0; }
- (bool)waiting { return _state == LOADING || (_playing && _starved); }
- (double)time { return _wanted >= 0 ? _wanted : _target >= 0 ? _target : _at; }

- (void)play:(bool)on {
    if (on && _state == BROKEN) return;
    _playing = on;
    if (on) _follows = true;
    // The screen stays on meanwhile.
    if (on && !_awake) _awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiated | NSActivityIdleDisplaySleepDisabled reason:@"A film plays"];
    if (!on && _awake) { [NSProcessInfo.processInfo endActivity:_awake]; _awake = nil; }
    _turns.paused = !on;
    int pause = !on;
    if (_mpv) mpv.set_property_async(_mpv, 0, "pause", MPV_FORMAT_FLAG, &pause);
}

- (void)seek:(double)at {
    _wanted = MAX(0, at);
    [self jump];
}

// Dragging asks for far more jumps than the network can serve, so only the newest one waits.
- (void)jump {
    if (_state != READY || _target >= 0 || _wanted < 0) return;
    _target = _at = _wanted;
    _wanted = -1;
    _follows = _playing;
    // mpv stops at the first picture that begins at the place or up to 5 ms before it. Wanted is the one that shows there.
    double to = _rate > 0 ? _target - 1 / _rate + 0.006 : _target;
    Piece p = [self pieceAt:_target];
    // What comes after the whole film on the line is its beginning.
    if (_pieces_n > 1) [self tell:@[ @"set", @"end", p.line > 0 ? @"none" : [NSString stringWithFormat:@"%.6f", _duration] ]];
    [self tell:@[ @"seek", [NSString stringWithFormat:@"%.6f", MAX(0, to - p.film) + p.line], @"absolute+exact" ]];
}

// mpv takes the cube of what it is told.
- (void)loud:(double)volume { [self set:"volume" to:100 * cbrt(volume)]; }

- (void)speed:(double)speed { [self set:"speed" to:speed]; }

- (void)fit:(NSSize)room on:(NSScreen *)screen {
    if (_mpv && screen && screen != _screen) {
        _screen = screen;
        // mpv leaves out what plays faster than the screen shows.
        [self set:"display-fps-override" to:screen.maximumFramesPerSecond];
        [_turns invalidate];
        _turns = [screen displayLinkWithTarget:self selector:@selector(turn:)];
        _turns.paused = !_playing;
        [_turns addToRunLoop:turns() forMode:NSDefaultRunLoopMode];
    }
    dispatch_async(_painter, ^{
        if (NSEqualSizes(room, self->_room)) return;
        self->_room = room;
        [self draw:true];
    });
}

- (void)rest:(bool)on {
    _rests = on;
    if (on) { [self play:false]; [self tell:@[ @"set", @"vid", @"no" ]]; }
    [self tell:@[ @"set", @"demuxer-max-bytes", on ? @RESTING : @AHEAD ]];
    [self tell:@[ @"set", @"demuxer-max-back-bytes", on ? @RESTING : @BEHIND ]];
    mpv_handle *with = _mpv;
    if (with) dispatch_async(_painter, ^{
        if (on) { [self tearDown]; return; }
        [self setUp:with];
        mpv.command_async(with, 0, (const char *[]){"set", "vid", "auto", NULL});
    });
}

- (void)close {
    if (!_mpv) return;
    [self play:false];
    [_turns invalidate];
    _turns = nil;
    mpv_handle *old = _mpv;
    _mpv = NULL;
    mpv.set_wakeup_callback(old, NULL, NULL);
    dispatch_async(_painter, ^{
        [self tearDown];
        mpv.terminate_destroy(old);
    });
}

- (void)turn:(CADisplayLink *)link {
    (void)link;
    os_unfair_lock_lock(&_free);
    if (_render) mpv.render_context_report_swap(_render);
    os_unfair_lock_unlock(&_free);
}

// The painter's own.

- (void)setUp:(mpv_handle *)with_mpv {
    CGLPixelFormatAttribute want[] = {kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_3_2_Core, kCGLPFAAccelerated, kCGLPFAAllowOfflineRenderers, 0};
    CGLPixelFormatObj format = NULL;
    GLint n;
    CGLChoosePixelFormat(want, &format, &n);
    if (!format) return;
    CGLCreateContext(format, NULL, &_gl);
    CGLDestroyPixelFormat(format);
    CGLSetCurrentContext(_gl);
    mpv_opengl_init_params gl = {gl_function, NULL};
    mpv_render_param with[] = {{MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_OPENGL}, {MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &gl}, {0}};
    if (mpv.render_context_create(&_render, with_mpv, with) < 0) return;
    mpv.render_context_set_update_callback(_render, has_picture, (__bridge void *)self);
}

- (void)dropSurfaces {
    glDeleteFramebuffers(SURFACES, _frames);
    glDeleteTextures(SURFACES, _textures);
    for (int i = 0; i < SURFACES; i++) if (_surfaces[i]) { CFRelease(_surfaces[i]); _surfaces[i] = NULL; }
    _painted = 0;
}

- (void)tearDown {
    if (!_gl) return;
    CGLSetCurrentContext(_gl);
    if (_render) {
        mpv.render_context_set_update_callback(_render, NULL, NULL);
        mpv_render_context *old = _render;
        os_unfair_lock_lock(&_free);
        _render = NULL;
        os_unfair_lock_unlock(&_free);
        mpv.render_context_free(old);
        [self dropSurfaces];
    }
    CGLSetCurrentContext(NULL);
    CGLDestroyContext(_gl);
    _gl = NULL;
    _drawn = NSZeroSize;
}

- (void)makeSurfaces:(NSSize)s {
    [self dropSurfaces];
    _drawn = s;
    glGenTextures(SURFACES, _textures);
    glGenFramebuffers(SURFACES, _frames);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    id colours = CFBridgingRelease(CGColorSpaceCopyPropertyList(space));
    CGColorSpaceRelease(space);
    for (int i = 0; i < SURFACES; i++) {
        _surfaces[i] = IOSurfaceCreate((__bridge CFDictionaryRef)@{
            (id)kIOSurfaceWidth : @(s.width), (id)kIOSurfaceHeight : @(s.height), (id)kIOSurfaceBytesPerElement : @4, (id)kIOSurfacePixelFormat : @((uint32_t)'BGRA')
        });
        _painted += IOSurfaceGetAllocSize(_surfaces[i]);
        IOSurfaceSetValue(_surfaces[i], kIOSurfaceColorSpace, (__bridge CFTypeRef)colours);
        glBindTexture(GL_TEXTURE_RECTANGLE, _textures[i]);
        CGLTexImageIOSurface2D(_gl, GL_TEXTURE_RECTANGLE, GL_RGBA8, (GLsizei)s.width, (GLsizei)s.height, GL_BGRA, GL_UNSIGNED_INT_8_8_8_8_REV, _surfaces[i], 0);
        glBindFramebuffer(GL_FRAMEBUFFER, _frames[i]);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_RECTANGLE, _textures[i], 0);
    }
}

// Draws the picture mpv has now, when it is new or has to be drawn `again` in another size.
- (void)draw:(bool)again {
    if (!_render) return;
    CGLSetCurrentContext(_gl);
    bool new = mpv.render_context_update(_render) & MPV_RENDER_UPDATE_FRAME;
    if ((!new && !again) || _shape.width < 1 || _shape.height < 1 || _room.width < 1 || _room.height < 1) return;
    double scale = MIN(_room.width / _shape.width, _room.height / _shape.height);
    NSSize s = NSMakeSize(MAX(2, round(_shape.width * scale)), MAX(2, round(_shape.height * scale)));
    if (!NSEqualSizes(s, _drawn)) [self makeSurfaces:s];
    // A film that is made smaller looks as good without that care, but one that is made larger would get soft.
    if (_careful != (scale > 1)) {
        _careful = scale > 1;
        NSString *simple = _careful ? @"auto" : @"yes";
        dispatch_async(dispatch_get_main_queue(), ^{ [self tell:@[ @"set", @"gpu-dumb-mode", simple ]]; });
    }
    // The oldest that is not on the screen. One that was drawn a moment ago may be on its way there, and nothing tells.
    int i = -1, oldest = 0;
    for (int k = 0; k < SURFACES; k++) {
        if (_used[k] < _used[oldest]) oldest = k;
        if (!IOSurfaceIsInUse(_surfaces[k]) && (i < 0 || _used[k] < _used[i])) i = k;
    }
    if (i < 0) i = oldest;
    _used[i] = ++_count;
    mpv_opengl_fbo frame = {(int)_frames[i], (int)s.width, (int)s.height, GL_RGBA8};
    mpv_render_param how[] = {{MPV_RENDER_PARAM_OPENGL_FBO, &frame}, {0}};
    mpv.render_context_render(_render, how);
    // Shown only once it is whole.
    glFinish();
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    _big.contents = _small.contents = (__bridge id)_surfaces[i];
    [CATransaction commit];
    // Else the screen tells.
    if (!_playing) mpv.render_context_report_swap(_render);
}
@end
