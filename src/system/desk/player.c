// The films of the tabs, and what of them the window shows. Blood draws it: the film, the small picture above the line, and the
// picture of a film that is still being opened are handed over as they change. For the main thread.
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "stage.h"
#include "web.h"

extern uint64_t blood_ui_toggle_fullscreen(uint64_t host);
extern uint64_t blood_ui_clipboard_read(uint64_t host, uint8_t *out, uint64_t room);

Window g_window = {.scale = 1};
static Hand g_hand;
static int g_screen;
static double g_volume = 1, g_speed = 1;

typedef struct { int64_t tab; Film *film; } Kept;
static Kept *g_kept;   // the films of the tabs that do not show
static int g_kept_n, g_kept_room;
static Film *g_film;
static int64_t g_tab;
static bool g_turned;  // whether another tab shows since the last look at the picture
static bool g_fresh;   // whether the film has not shown yet
static double g_since; // when it came to where it was sent

// The window's handle and size, before everything else in a turn.
void klisha_window(uint64_t host, double wide, double tall, double scale) {
    g_window = (Window){host, wide, tall, scale > 0 ? scale : 1};
    look(&g_hand);
}

static void place(int screen) {
    bool whole = screen == 3;
    double w = whole ? g_window.wide : g_window.wide - 2 * BESIDE, h = whole ? g_window.tall : g_window.tall - ABOVE - BESIDE;
    film_fit(g_film, fmax(1, w) * g_window.scale, fmax(1, h) * g_window.scale);
    film_listen(g_film);
    for (int i = 0; i < g_kept_n; i++) film_listen(g_kept[i].film);
    // A new film shows its beginning first, and the place it was sent to a picture or two after it says that it is there.
    // So it stays unseen until then.
    if (!g_fresh) return;
    if (film_state(g_film) == READY && canvas_drawn(film_canvas(g_film)) && !film_seeking(g_film)) { if (now() - g_since > 0.06) g_fresh = false; } else g_since = now();
}

static struct { char *sheet, *headers; int col, row, cols; double tall; } g_peek;
static char *g_dusk;

void klisha_place(int32_t screen) {
    g_screen = screen;
    place(screen);
    stage(&(Scene){screen, g_tab, g_film, g_fresh, g_dusk ? g_dusk : ""});
}

static void put(char **to, const uint8_t *p, uint64_t n) {
    if (*to && strlen(*to) == n && (!n || !memcmp(*to, p, n))) return;
    free(*to);
    *to = text(p, n);
}

void klisha_peek(const uint8_t *sheet, uint64_t sn, const uint8_t *h, uint64_t hn, int32_t col, int32_t row, int32_t cols, double tall, double left, double foot, double w, double high) {
    (void)left; (void)foot; (void)w; (void)high;
    put(&g_peek.sheet, sheet, sn);
    put(&g_peek.headers, h, hn);
    g_peek.col = col; g_peek.row = row; g_peek.cols = cols; g_peek.tall = tall;
}

void klisha_dusk(int64_t tab, const uint8_t *p, uint64_t n) {
    (void)tab;
    put(&g_dusk, p, n);
}

// The pictures, as `Sight` in `player.blood` counts them.
enum { FILM, TILE, DUSK, SIGHTS };
static struct { bool there; char *name; uint64_t seen; Bytes px; Picture now; } g_sights[SIGHTS];

static int gone(int i) {
    bool was = g_sights[i].there;
    g_sights[i].there = false;
    g_sights[i].seen = 0;
    free(g_sights[i].name);
    g_sights[i].name = NULL;
    return was ? -1 : 0;
}

// Looks whether a picture has changed: 1 says how wide and high the new one is, -1 that there is none any more, 0 that all is as before.
int32_t klisha_sight(int32_t i, double *out, uint64_t room) {
    if (i < 0 || i >= SIGHTS || room < 2) return 0;
    Picture *p = &g_sights[i].now;
    if (i == FILM) {
        // Nor does that of another tab stay.
        if (!g_film || g_turned) { g_turned = false; return gone(i); }
        // The one before stays until the new one can take its place, unless that cannot be shown at all.
        if (film_state(g_film) == BROKEN) return gone(i);
        if (g_fresh || !canvas_picture(film_canvas(g_film), &g_sights[i].seen, p)) return 0;
    } else {
        const char *address = i == TILE ? g_peek.sheet : g_dusk;
        if (!address || !*address) return gone(i);
        char name[4096];
        snprintf(name, sizeof name, "%d %d %s", i == TILE ? g_peek.col : 0, i == TILE ? g_peek.row : 0, address);
        if (g_sights[i].there && !strcmp(g_sights[i].name, name)) return 0;
        Picture all;
        if (!web_picture(address, i == TILE ? g_peek.headers : "", &all)) return gone(i);
        int x = 0, y = 0, w = all.w, h = all.h;
        if (i == TILE) {
            // The last sheet may have fewer rows, so the height comes from the width.
            double wide = (double)all.w / (g_peek.cols > 0 ? g_peek.cols : 1);
            x = (int)(g_peek.col * wide); y = (int)(g_peek.row * wide * g_peek.tall);
            w = (int)wide; h = (int)(wide * g_peek.tall);
            if (w < 1 || h < 1 || x < 0 || y < 0 || x + w > all.w || y + h > all.h) return gone(i);
        }
        Bytes *px = &g_sights[i].px;
        px->n = 0;
        for (int k = 0; k < h; k++) if (!add(px, all.px + ((size_t)(y + k) * (size_t)all.w + (size_t)x) * 4, (size_t)w * 4)) return gone(i);
        *p = (Picture){px->p, w, h};
        free(g_sights[i].name);
        g_sights[i].name = text((const uint8_t *)name, strlen(name));
    }
    g_sights[i].there = true;
    out[0] = p->w;
    out[1] = p->h;
    return 1;
}

// Copies the new picture, which `klisha_sight` has just told of.
int32_t klisha_pixels(int32_t i, uint8_t *out, uint64_t room) {
    if (i < 0 || i >= SIGHTS || !g_sights[i].there) return 0;
    Picture p = g_sights[i].now;
    size_t n = (size_t)p.w * (size_t)p.h * 4;
    if (n > room) return 0;
    memcpy(out, p.px, n);
    return 1;
}

static void begin(Film *f, bool fresh) {
    g_film = f;
    g_fresh = fresh;
    g_since = now();
    g_sights[FILM].seen = 0;
    film_loud(f, g_volume);
    film_speed(f, g_speed);
}

void klisha_close(void) {
    film_close(g_film);
    begin(NULL, false);
}

static Film *take_kept(int64_t tab) {
    for (int i = 0; i < g_kept_n; i++) {
        if (g_kept[i].tab != tab) continue;
        Film *f = g_kept[i].film;
        g_kept[i] = g_kept[--g_kept_n];
        return f;
    }
    return NULL;
}

void klisha_tab(int64_t tab) {
    if (tab == g_tab) return;
    bool room = g_kept_n < g_kept_room;
    if (!room) {
        int more = g_kept_room ? g_kept_room * 2 : 8;
        Kept *all = realloc(g_kept, (size_t)more * sizeof *all);
        if (all) { g_kept = all; g_kept_room = more; room = true; }
    }
    // One that is not loaded yet, or cannot be, is opened anew.
    if (room && film_state(g_film) == READY) { film_rest(g_film, true); g_kept[g_kept_n++] = (Kept){g_tab, g_film}; } else film_close(g_film);
    Film *f = take_kept(tab);
    film_rest(f, false);
    g_tab = tab;
    g_turned = !f;
    begin(f, false);
}

void klisha_forget(int64_t tab) {
    if (tab == g_tab) klisha_close(); else film_close(take_kept(tab));
}

int32_t klisha_open(const uint8_t *v, uint64_t vn, const uint8_t *a, uint64_t an, const uint8_t *h, uint64_t hn, double ready_at, double length, const double *cuts, uint64_t cn) {
    char *video = text(v, vn), *audio = text(a, an), *headers = text(h, hn);
    Bytes source = {0};
    add(&source, video, strlen(video));
    add(&source, " ", 1);
    add(&source, audio, strlen(audio));
    for (uint64_t i = 0; i < cn; i++) { char one[40]; add(&source, one, (size_t)snprintf(one, sizeof one, " %f", cuts[i])); }
    bool new = film_state(g_film) == BROKEN || strcmp((char *)source.p, film_source(g_film));
    if (new) {
        film_close(g_film);
        begin(film_open(video, audio, headers, (char *)source.p, ready_at, length, cuts, (int)(cn / 2)), true);
    }
    drop(&source);
    free(video);
    free(audio);
    free(headers);
    return new;
}

double klisha_film_memory(int64_t tab) {
    if (tab == g_tab) return film_memory(g_film);
    for (int i = 0; i < g_kept_n; i++) if (g_kept[i].tab == tab) return film_memory(g_kept[i].film);
    return 0;
}

int32_t klisha_state(void) { return (int32_t)film_state(g_film); }
double klisha_time(void) { return film_time(g_film); }
double klisha_duration(void) { return film_duration(g_film); }
double klisha_width(void) { return film_width(g_film); }
double klisha_height(void) { return film_height(g_film); }
int32_t klisha_playing(void) { return film_playing(g_film); }
int32_t klisha_seeking(void) { return film_seeking(g_film); }
int32_t klisha_waiting(void) { return film_waiting(g_film); }
void klisha_play(int32_t on) { film_play(g_film, on); }
void klisha_seek(double at) { film_seek(g_film, at); }
int32_t klisha_loaded(double *out, uint64_t room) { return film_parts(g_film, (double (*)[2])out, (int)(room / 2)); }
int64_t klisha_why(uint8_t *out, uint64_t room) { const char *why = film_why(g_film); return hand_over(why, strlen(why), out, room); }
void klisha_loud(double volume) { if (g_volume != volume) film_loud(g_film, g_volume = volume); }
void klisha_speed(double speed) { if (g_speed != speed) film_speed(g_film, g_speed = speed); }

// The hand.

// Tells `x`, `y`, `wide` and `tall` of a `Spot`.
void klisha_pointer(double *out, uint64_t room) {
    if (room < 4) return;
    out[0] = g_hand.there ? g_hand.x : -1000; out[1] = g_hand.there ? g_hand.y : -1000; out[2] = g_window.wide; out[3] = g_window.tall;
}
int32_t klisha_held(void) { return g_hand.left && g_hand.inside; }
int32_t klisha_whole(void) { return g_hand.whole; }
int32_t klisha_space(void) { return space_down(); }
void klisha_fill(void) { blood_ui_toggle_fullscreen(g_window.host); }

// Whether the pointer is over the film. Where the system does not tell, what lies on the film always shows.
int32_t klisha_over(void) {
    if (!g_hand.there) return 1;
    if (!g_hand.inside) return 0;
    double beside = g_screen == 3 ? 0 : BESIDE, above = g_screen == 3 ? 0 : ABOVE;
    return g_hand.x >= beside && g_hand.x < g_window.wide - beside && g_hand.y >= above && g_hand.y < g_window.tall - beside;
}

// Whether the film plays and the pointer has rested for a while.
static const double REST = 2.5;
int32_t klisha_alone(void) { return g_hand.there && film_playing(g_film) && now() - g_hand.moved > REST; }

void klisha_hush(int32_t on) {
    static bool hushed;
    bool hush = on && g_hand.front && g_screen && klisha_over();
    if (hush != hushed) hide_pointer(hush);
    hushed = hush;
}

// Files, links and the clipboard.

int64_t klisha_paste(uint8_t *out, uint64_t room) {
    uint64_t n = blood_ui_clipboard_read(g_window.host, out, room);
    return n <= room ? (int64_t)n : 0;
}

static Lock g_drops = LOCK_INIT;
static Bytes g_dropped;

void bring(const char *what) {
    lock(&g_drops);
    if (g_dropped.n) add(&g_dropped, "\n", 1);
    add(&g_dropped, what, strlen(what));
    unlock(&g_drops);
}

int64_t klisha_dropped(uint8_t *out, uint64_t room) {
    lock(&g_drops);
    int64_t n = hand_over(g_dropped.p, g_dropped.n, out, room);
    g_dropped.n = 0;
    unlock(&g_drops);
    return n;
}

static bool copy_file(const char *from, const char *to) {
    FILE *in = open_file(from, "rb"), *out = in ? open_file(to, "wb") : NULL;
    bool good = out;
    char *some = malloc(1 << 20);
    for (size_t n; good && some && (n = fread(some, 1, 1 << 20, in));) good = fwrite(some, 1, n, out) == n;
    good = good && some && !ferror(in);
    free(some);
    if (in) fclose(in);
    if (out && fclose(out)) good = false;
    return good;
}

// Copies a file to Downloads, and `words` beside it under the same name.
int64_t klisha_save(const uint8_t *f, uint64_t fn, const uint8_t *w, uint64_t wn, const uint8_t *n, uint64_t nn, uint8_t *out, uint64_t room) {
    char folder[1024], to[2400], beside[2400];
    if (!downloads_folder(folder, sizeof folder)) return 0;
    char *file = text(f, fn), *words = text(w, wn), *name = text(n, nn);
    // Neither Windows nor a file system has room for these in a name.
    for (char *c = name; *c; c++) if (strchr("<>:\"/\\|?*", *c) || (unsigned char)*c < 32) *c = '-';
    size_t stem = strlen(name);
    if (stem > 4 && !strcmp(name + stem - 4, ".mp4")) stem -= 4;
    // A film can have a longer name than a file.
    if (stem > 200) { stem = 200; while (stem && ((unsigned char)name[stem] & 0xc0) == 0x80) stem--; }
    for (int i = 1; i < 10000; i++) {
        char more[16] = "";
        if (i > 1) snprintf(more, sizeof more, " (%d)", i);
        snprintf(to, sizeof to, "%s" SLASH "%.*s%s.mp4", folder, (int)stem, name, more);
        snprintf(beside, sizeof beside, "%s" SLASH "%.*s%s.srt", folder, (int)stem, name, more);
        if (!file_there(to) && !(wn && file_there(beside))) break;
    }
    bool good = copy_file(file, to) && (!wn || copy_file(words, beside));
    free(file);
    free(words);
    free(name);
    return good ? hand_over(to, strlen(to), out, room) : 0;
}

// Only an app for the Mac renews itself.
int64_t klisha_home(uint8_t *out, uint64_t room) { (void)out; (void)room; return 0; }
