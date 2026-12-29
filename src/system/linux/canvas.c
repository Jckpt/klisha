// mpv draws the film into memory, and Blood shows it as one of its own pictures.
#include "../desk/canvas.h"
#include <math.h>
#include <stdlib.h>

// No picture is drawn longer than this, nor larger than the film is. A larger window enlarges it.
static const double MOST = 2560;

// Pictures begin at a whole line of the cache, and so does each of their lines, or mpv is slow.
enum { ALIGN = 64 };
typedef struct { uint8_t *raw, *px; size_t room; int w, h; } Sheet;

struct Canvas {
    mpv_handle *mpv;
    Sheet mine;             // what was handed over last
    // The painter's, under `lock`, but for `render` and `back`, which only it touches.
    Lock lock;
    Bell bell;
    bool news, again, ends;
    int want_w, want_h;
    Sheet front, back;
    uint64_t count;
    mpv_render_context *render;
};

void canvas_options(mpv_handle *m) {
    mpv.set_option_string(m, "vo", "libmpv");
    mpv.set_option_string(m, "hwdec", "auto-copy-safe");
    // The processor makes the pictures smaller, for which this is good enough and fast.
    mpv.set_option_string(m, "sws-scaler", "bilinear");
    mpv.set_option_string(m, "sws-fast", "yes");
    mpv.set_option_string(m, "sws-allow-zimg", "no");
}

static bool fit_sheet(Sheet *s, int w, int h) {
    size_t line = ((size_t)w * 4 + ALIGN - 1) / ALIGN * ALIGN, need = line * (size_t)h + ALIGN;
    if (need > s->room) {
        free(s->raw);
        s->raw = malloc(need);
        s->room = s->raw ? need : 0;
        if (!s->raw) return false;
        s->px = s->raw + (ALIGN - (uintptr_t)s->raw % ALIGN) % ALIGN;
    }
    s->w = w; s->h = h;
    return true;
}
static size_t line_of(const Sheet *s) { return ((size_t)s->w * 4 + ALIGN - 1) / ALIGN * ALIGN; }

static void has_picture(void *with) {
    Canvas *c = with;
    lock(&c->lock);
    c->news = true;
    bell_ring(&c->bell);
    unlock(&c->lock);
}

// Draws the pictures of a film as mpv has them, each at its time, until the film ends. What is left of it goes then.
static void paint(void *with) {
    Canvas *c = with;
    lock(&c->lock);
    while (!c->ends) {
        if (!c->news && !c->again) { bell_wait(&c->bell, &c->lock); continue; }
        bool again = c->again;
        int w = c->want_w, h = c->want_h;
        c->news = false;
        if (w > 0) c->again = false;
        unlock(&c->lock);
        bool new = mpv.render_context_update(c->render) & MPV_RENDER_UPDATE_FRAME, drawn = false;
        if ((new || again) && w > 0 && fit_sheet(&c->back, w, h)) {
            int size[2] = {w, h};
            size_t line = line_of(&c->back);
            mpv_render_param how[] = {{MPV_RENDER_PARAM_SW_SIZE, size}, {MPV_RENDER_PARAM_SW_FORMAT, "rgb0"}, {MPV_RENDER_PARAM_SW_STRIDE, &line}, {MPV_RENDER_PARAM_SW_POINTER, c->back.px}, {0}};
            drawn = mpv.render_context_render(c->render, how) >= 0;
        }
        lock(&c->lock);
        // One that came before the size of the film was known is drawn once that is.
        if (new && w <= 0) c->again = true;
        if (drawn) { Sheet s = c->front; c->front = c->back; c->back = s; c->count++; }
        // Without a size there is nothing to do until the main thread tells one, which rings.
        if (w <= 0 && !c->ends && !c->news) bell_wait(&c->bell, &c->lock);
    }
    unlock(&c->lock);
    mpv.render_context_set_update_callback(c->render, NULL, NULL);
    mpv.render_context_free(c->render);
    mpv.terminate_destroy(c->mpv);
    free(c->front.raw);
    free(c->back.raw);
    free(c->mine.raw);
    free(c);
}

Canvas *canvas_open(mpv_handle *m, const char **why) {
    Canvas *c = calloc(1, sizeof *c);
    if (!c) { *why = mpv.error_string(MPV_ERROR_NOMEM); return NULL; }
    c->mpv = m;
    lock_make(&c->lock);
    bell_make(&c->bell);
    mpv_render_param with[] = {{MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_SW}, {0}};
    int bad = mpv.render_context_create(&c->render, m, with);
    if (bad >= 0) {
        mpv.render_context_set_update_callback(c->render, has_picture, c);
        if (thread(paint, c)) return c;
        bad = MPV_ERROR_NOMEM;
        mpv.render_context_free(c->render);
    }
    *why = mpv.error_string(bad);
    free(c);
    return NULL;
}

void canvas_close(Canvas *c) {
    if (!c) return;
    lock(&c->lock);
    c->ends = true;
    bell_ring(&c->bell);
    unlock(&c->lock);
}

void canvas_fit(Canvas *c, double wide, double tall, double by) {
    double less = fmin(1, fmin(1 / by, MOST / fmax(wide, tall)));
    int w = (int)fmax(2, round(wide * less)), h = (int)fmax(2, round(tall * less));
    lock(&c->lock);
    if (w != c->want_w || h != c->want_h) { c->want_w = w; c->want_h = h; c->again = true; bell_ring(&c->bell); }
    unlock(&c->lock);
}

void canvas_hears(Canvas *c, const mpv_event *e) { (void)c; (void)e; }
void *canvas_chain(Canvas *c) { (void)c; return NULL; }

double canvas_memory(Canvas *c) {
    lock(&c->lock);
    double all = (double)(c->front.room + c->back.room + c->mine.room);
    unlock(&c->lock);
    return all;
}

bool canvas_drawn(Canvas *c) {
    if (!c) return false;
    lock(&c->lock);
    bool there = c->count > 0;
    unlock(&c->lock);
    return there;
}

bool canvas_picture(Canvas *c, uint64_t *seen, Picture *out) {
    if (!c) return false;
    lock(&c->lock);
    bool new = c->count > 0 && c->count != *seen;
    if (new) {
        *seen = c->count;
        // Its lines go close together, and what mpv leaves open is made solid.
        int w = c->front.w, h = c->front.h;
        new = fit_sheet(&c->mine, w, h);
        size_t line = line_of(&c->front);
        for (int y = 0; new && y < h; y++) {
            const uint32_t *from = (const uint32_t *)(const void *)(c->front.px + (size_t)y * line);
            uint32_t *to = (uint32_t *)(void *)c->mine.px + (size_t)y * (size_t)w;
            for (int x = 0; x < w; x++) to[x] = from[x] | 0xff000000u;
        }
        *out = (Picture){c->mine.px, w, h};
    }
    unlock(&c->lock);
    return new;
}
