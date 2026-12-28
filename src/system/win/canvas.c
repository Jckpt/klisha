// mpv draws the film on the graphics card into a swap chain of its own, which `stage.c` puts under the window. No picture of it
// ever comes through the processor.
#include "../desk/canvas.h"
#include "os.h"
#include <d3d11.h>
#include <dxgi1_4.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

enum { CHAIN = 100 };  // above the numbers of `film.c`

struct Canvas { mpv_handle *mpv; IUnknown *chain; int w, h; };

void canvas_options(mpv_handle *m) {
    char size[32];
    // Until the film says how large it is.
    snprintf(size, sizeof size, "%dx%d", (int)fmax(16, g_window.wide * g_window.scale), (int)fmax(16, g_window.tall * g_window.scale));
    const char *options[][2] = {
        {"vo", "gpu-next"}, {"gpu-api", "d3d11"}, {"gpu-context", "d3d11"}, {"d3d11-output-mode", "composition"}, {"d3d11-composition-size", size},
        // The card decodes it, and the picture stays there.
        {"hwdec", "d3d11va,auto-safe"},
        // Good enough for the eye while it moves, and much less work.
        {"scale", "bilinear"}, {"dscale", "bilinear"}, {"cscale", "bilinear"}, {"correct-downscaling", "yes"}, {"linear-downscaling", "no"}, {"sigmoid-upscaling", "no"},
        {"deband", "no"}, {"hdr-compute-peak", "no"},
    };
    for (size_t i = 0; i < sizeof options / sizeof *options; i++) mpv.set_option_string(m, options[i][0], options[i][1]);
    // Without a folder of its own settings mpv would have the card's programs made anew for every film.
    char folder[1024];
    if (cache_folder(folder, sizeof folder - 16)) {
        strcat(folder, "\\shaders");
        if (make_folder(folder)) { mpv.set_option_string(m, "gpu-shader-cache", "yes"); mpv.set_option_string(m, "gpu-shader-cache-dir", folder); }
    }
    // The card that the screen hangs on, or each picture goes from one to the other.
    char card[256];
    if (window_card(card, sizeof card)) mpv.set_option_string(m, "d3d11-adapter", card);
}

Canvas *canvas_open(mpv_handle *m, const char **why) {
    Canvas *c = calloc(1, sizeof *c);
    if (c) c->mpv = m; else *why = mpv.error_string(MPV_ERROR_NOMEM);
    return c;
}

void canvas_hears(Canvas *c, const mpv_event *e) {
    if (!c) return;
    if (e->event_id == MPV_EVENT_VIDEO_RECONFIG || e->event_id == MPV_EVENT_PLAYBACK_RESTART) mpv.get_property_async(c->mpv, CHAIN, "display-swapchain", MPV_FORMAT_INT64);
    if (e->event_id != MPV_EVENT_GET_PROPERTY_REPLY || e->reply_userdata != CHAIN || e->error < 0) return;
    IUnknown *chain = (IUnknown *)(intptr_t)*(int64_t *)((mpv_event_property *)e->data)->data;
    if (chain == c->chain) return;
    if (chain) IUnknown_AddRef(chain);
    if (c->chain) IUnknown_Release(c->chain);
    c->chain = chain;
}

void canvas_fit(Canvas *c, double wide, double tall, double by) {
    (void)by;
    int w = (int)fmax(16, round(wide)), h = (int)fmax(16, round(tall));
    if (w == c->w && h == c->h) return;
    c->w = w;
    c->h = h;
    char size[32], *all = size;
    snprintf(size, sizeof size, "%dx%d", w, h);
    mpv.set_property_async(c->mpv, 0, "d3d11-composition-size", MPV_FORMAT_STRING, &all);
}

bool canvas_drawn(Canvas *c) { return c && c->chain; }
bool canvas_picture(Canvas *c, uint64_t *seen, Picture *out) { (void)c; (void)seen; (void)out; return false; }
void *canvas_chain(Canvas *c) { return c ? c->chain : NULL; }
double canvas_memory(Canvas *c) { return 3.0 * 4 * c->w * c->h; }

static void end(void *m) { mpv.terminate_destroy(m); }

void canvas_close(Canvas *c) {
    if (!c) return;
    if (c->chain) IUnknown_Release(c->chain);
    if (!thread(end, c->mpv)) mpv.terminate_destroy(c->mpv);
    free(c);
}
