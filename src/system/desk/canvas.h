#pragma once
#include "os.h"
#include "../mpv/client.h"
#include "../mpv/render.h"

// The functions of libmpv, once `load_mpv` has found them.
#define MPV_FUNCTIONS(X) \
    X(create) X(set_option_string) X(request_log_messages) X(initialize) X(error_string) X(observe_property) \
    X(command_async) X(set_property_async) X(get_property_async) X(wait_event) X(terminate_destroy) \
    X(render_context_create) X(render_context_set_update_callback) X(render_context_free) X(render_context_update) X(render_context_render)
#define MPV_FIELD(name) __typeof__(&mpv_##name) name;
extern struct Mpv { MPV_FUNCTIONS(MPV_FIELD) } mpv;

typedef struct { const uint8_t *px; int w, h; } Picture;  // in RGBA, one line right after the other

// What the pictures of a film are drawn on: `linux/canvas.c` has mpv draw them into memory, and `win/canvas.c` on the graphics
// card, where they stay. For the main thread.
typedef struct Canvas Canvas;

// Before mpv is started, and after. `why` says what went wrong when there is none.
void canvas_options(mpv_handle *m);
Canvas *canvas_open(mpv_handle *m, const char **why);
// How large to draw a film, which would like to be `w` by `h` and is `by` times as large as it is then.
void canvas_fit(Canvas *c, double w, double h, double by);
// Whether there is a picture.
bool canvas_drawn(Canvas *c);
// The newest one when it is in memory and another than `*seen`. It stays as it is until the next call.
bool canvas_picture(Canvas *c, uint64_t *seen, Picture *out);
// The swap chain that mpv shows them with, or NULL.
void *canvas_chain(Canvas *c);
double canvas_memory(Canvas *c);
// Hears of what mpv says.
void canvas_hears(Canvas *c, const mpv_event *e);
// Ends mpv too, which takes a while, so it is done beside everything else.
void canvas_close(Canvas *c);
