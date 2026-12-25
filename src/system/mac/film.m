#define GL_SILENCE_DEPRECATION
#import "film.h"
#import <IOSurface/IOSurface.h>
#import <OpenGL/CGLIOSurface.h>
#import <OpenGL/OpenGL.h>
#import <OpenGL/gl3.h>
#import <QuartzCore/QuartzCore.h>
#include <dlfcn.h>
#include "mpv/client.h"
#include "mpv/render_gl.h"

// libmpv is where Homebrew puts it, like yt-dlp and ffmpeg, which are not a part of the app either.
#define FUNCTIONS(X) \
    X(create) X(set_option_string) X(request_log_messages) X(initialize) X(error_string) X(observe_property) \
    X(set_wakeup_callback) X(command_async) X(set_property_async) X(wait_event) X(terminate_destroy) \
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

enum { DURATION = 1, TIME, ENDED, STARVED, WIDTH, HEIGHT, RATE };
enum { SURFACES = 3 };

@interface KlishaFilm ()
- (void)listen;
- (void)draw:(bool)again;
@end

static void *gl_function(void *ctx, const char *name) { (void)ctx; return dlsym(RTLD_DEFAULT, name); }
static void has_news(void *film) {
    KlishaFilm *f = (__bridge KlishaFilm *)film;
    dispatch_async(dispatch_get_main_queue(), ^{ [f listen]; });
}

@implementation KlishaFilm {
    mpv_handle *_mpv;
    dispatch_queue_t _painter;
    NSHashTable<CALayer *> *_layers;
    NSMutableArray<NSString *> *_said;
    id _awake;
    double _wanted, _target;  // the newest jump not yet begun, and where the one under way will land, or -1
    double _at, _rate, _speed;
    bool _follows;            // the place is where the film is, and not where it was sent
    bool _starved;
    // Only for the painter.
    mpv_render_context *_render;
    CGLContextObj _gl;
    IOSurfaceRef _surfaces[SURFACES];
    GLuint _textures[SURFACES], _frames[SURFACES];
    NSSize _drawn, _room, _shape;
    int _last;
}

static void has_picture(void *film) {
    KlishaFilm *f = (__bridge KlishaFilm *)film;
    dispatch_async(f->_painter, ^{ [f draw:false]; });
}

- (instancetype)initWithVideo:(NSString *)video audio:(NSString *)audio headers:(NSArray<NSString *> *)headers source:(NSString *)source {
    self = [super init];
    _source = source;
    _state = 1;
    _wanted = _target = -1;
    _speed = 1;
    _fresh = true;
    _said = [NSMutableArray array];
    _layers = [NSHashTable weakObjectsHashTable];
    _painter = dispatch_queue_create("com.jckpt.klisha.film", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    [self showIn:_big = [CALayer layer]];
    [self showIn:_small = [CALayer layer]];

    NSString *missing = load_mpv();
    if (missing) { [self fail:missing]; return self; }
    _mpv = mpv.create();
    const char *options[][2] = {
        {"config", "no"}, {"ytdl", "no"}, {"vo", "libmpv"}, {"hwdec", "videotoolbox"}, {"pause", "yes"}, {"keep-open", "yes"},
        {"hr-seek", "yes"}, {"sid", "no"}, {"osd-level", "0"}, {"input-media-keys", "no"}, {"audio-client-name", "Klisha"}, {"target-prim", "bt.709"},
        // From the web only a few seconds ahead: the rest of the film stays where it is.
        {"cache-secs", "5"}, {"demuxer-max-bytes", "64MiB"}, {"demuxer-max-back-bytes", "8MiB"}, {"demuxer-donate-buffer", "no"},
        // Half as large as the usual ones, which take 50 MB each for a film as large as the screen.
        {"fbo-format", "rgb10_a2"},
    };
    for (size_t i = 0; i < sizeof options / sizeof *options; i++) mpv.set_option_string(_mpv, options[i][0], options[i][1]);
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
    mpv.set_wakeup_callback(_mpv, has_news, (__bridge void *)self);
    for (NSString *line in headers) [self tell:@[ @"change-list", @"http-header-fields", @"append", line ]];
    if (audio.length) [self tell:@[ @"change-list", @"audio-files", @"append", audio ]];
    [self tell:@[ @"loadfile", video ]];
    return self;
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
    _state = 3;
    [self play:false];
}

- (void)listen {
    while (_mpv) {
        mpv_event *e = mpv.wait_event(_mpv, 0);
        switch (e->event_id) {
            case MPV_EVENT_NONE: return;
            case MPV_EVENT_PLAYBACK_RESTART:
                // Its picture is ready, at the beginning or where it was sent.
                if (_state == 1) _state = 2;
                _target = -1;
                [self jump];
                break;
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
                break;
            }
            default: break;
        }
    }
}

- (void)learn:(uint64_t)what number:(double)x {
    switch (what) {
        case DURATION: _duration = x; break;
        case TIME: if (_follows && !self.seeking) _at = x; break;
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
        default: break;
    }
}

- (bool)seeking { return _wanted >= 0 || _target >= 0; }
- (bool)waiting { return _state == 1 || (_playing && _starved); }
- (double)time { return _wanted >= 0 ? _wanted : _target >= 0 ? _target : _at; }

- (void)play:(bool)on {
    if (on && _state == 3) return;
    _playing = on;
    if (on) _follows = true;
    // The screen stays on meanwhile.
    if (on && !_awake) _awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiated | NSActivityIdleDisplaySleepDisabled reason:@"A film plays"];
    if (!on && _awake) { [NSProcessInfo.processInfo endActivity:_awake]; _awake = nil; }
    int pause = !on;
    if (_mpv) mpv.set_property_async(_mpv, 0, "pause", MPV_FORMAT_FLAG, &pause);
}

- (void)seek:(double)at {
    _wanted = MAX(0, at);
    [self jump];
}

// Dragging asks for far more jumps than the network can serve, so only the newest one waits.
- (void)jump {
    if (_state != 2 || _target >= 0 || _wanted < 0) return;
    _target = _at = _wanted;
    _wanted = -1;
    _follows = _playing;
    // mpv stops at the first picture that begins at the place or up to 5 ms before it. Wanted is the one that shows there.
    double to = _rate > 0 ? _target - 1 / _rate + 0.006 : _target;
    [self tell:@[ @"seek", [NSString stringWithFormat:@"%.6f", MAX(0, to)], @"absolute+exact" ]];
}

// mpv takes the cube of what it is told.
- (void)loud:(double)volume { [self set:"volume" to:100 * cbrt(volume)]; }

- (void)speed:(double)speed {
    if (speed == _speed) return;
    _speed = speed;
    [self set:"speed" to:speed];
    [self set:"cache-secs" to:5 * MAX(1, speed)];
}

- (void)fit:(NSSize)room {
    dispatch_async(_painter, ^{
        if (NSEqualSizes(room, self->_room)) return;
        self->_room = room;
        [self draw:true];
    });
}

- (void)rest:(bool)on {
    if (on) { [self play:false]; [self tell:@[ @"set", @"vid", @"no" ]]; }
    mpv_handle *with = _mpv;
    if (with) dispatch_async(_painter, ^{
        if (on) { [self tearDown]; return; }
        [self setUp:with];
        mpv.command_async(with, 0, (const char *[]){"set", "vid", "auto", NULL});
    });
}

- (void)showIn:(CALayer *)layer {
    layer.contentsGravity = kCAGravityResizeAspect;
    layer.contents = _big.contents;
    @synchronized(_layers) { [_layers addObject:layer]; }
}

- (void)leave:(CALayer *)layer {
    @synchronized(_layers) { [_layers removeObject:layer]; }
}

- (void)close {
    if (!_mpv) return;
    [self play:false];
    mpv_handle *old = _mpv;
    _mpv = NULL;
    mpv.set_wakeup_callback(old, NULL, NULL);
    dispatch_async(_painter, ^{
        [self tearDown];
        mpv.terminate_destroy(old);
    });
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
    if (mpv.render_context_create(&_render, with_mpv, with) < 0) { _render = NULL; return; }
    mpv.render_context_set_update_callback(_render, has_picture, (__bridge void *)self);
}

- (void)dropSurfaces {
    glDeleteFramebuffers(SURFACES, _frames);
    glDeleteTextures(SURFACES, _textures);
    for (int i = 0; i < SURFACES; i++) if (_surfaces[i]) { CFRelease(_surfaces[i]); _surfaces[i] = NULL; }
}

- (void)tearDown {
    if (_gl) CGLSetCurrentContext(_gl);
    if (_render) {
        mpv.render_context_set_update_callback(_render, NULL, NULL);
        mpv.render_context_free(_render);
        _render = NULL;
        [self dropSurfaces];
    }
    CGLSetCurrentContext(NULL);
    if (_gl) CGLDestroyContext(_gl);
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
    int i = (_last + 1) % SURFACES;
    if (IOSurfaceIsInUse(_surfaces[i])) i = (i + 1) % SURFACES;
    _last = i;
    mpv_opengl_fbo frame = {(int)_frames[i], (int)s.width, (int)s.height, GL_RGBA8};
    mpv_render_param how[] = {{MPV_RENDER_PARAM_OPENGL_FBO, &frame}, {0}};
    mpv.render_context_render(_render, how);
    glFlush();
    NSArray<CALayer *> *layers;
    @synchronized(_layers) { layers = _layers.allObjects; }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    for (CALayer *layer in layers) layer.contents = (__bridge id)_surfaces[i];
    [CATransaction commit];
    mpv.render_context_report_swap(_render);
}
@end
