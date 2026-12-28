// The film, as `mac/film.m` has it, on a `Canvas` of the system.
#include "film.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "canvas.h"

struct Mpv mpv;
#define FIND(name) if (!(mpv.name = (__typeof__(mpv.name))mpv_function(library, "mpv_" #name))) { snprintf(why, room, "libmpv has no mpv_" #name); mpv.create = NULL; return false; }

static bool load_mpv(char *why, size_t room) {
    if (mpv.create) return true;
    void *library = mpv_library(why, room);
    if (!library) return false;
    MPV_FUNCTIONS(FIND)
    return true;
}

enum { DURATION = 1, TIME, ENDED, STARVED, WIDTH, HEIGHT, RATE, CACHE };

// A film from the web is given to mpv as a line of pieces: first the whole film, then once more what is left of it without the
// parts to pass over. It plays the second, and so loads past those parts by itself. The first is for who goes into one by hand.
// Without such parts the film is the only piece.
typedef struct { double line, film, end; } Piece;  // where it begins on the line, and from where to where it goes in the film
enum { PIECES = 64, PARTS = 16, SAID = 3, LINE = 400 };

// How much of a film from the web is kept in memory ahead and behind, as mpv does by itself, and in a tab that does not show.
#define AHEAD "150MiB"
#define BEHIND "50MiB"
#define RESTING "1MiB"

// What mpv, its decoder and its sound take beside what can be counted, in bytes, about.
static const double SHOWS = 80e6;

struct Film {
    mpv_handle *mpv;
    char *source, *video;
    double ready_at;
    State state;
    char said[SAID][LINE], why[SAID * (LINE + 1)];
    int said_n;
    double duration, width, height, rate;
    bool playing;
    double wanted, target;  // the newest jump not yet begun, and where the one under way will land, or -1
    double at;
    bool follows;           // the place is where the film is, and not where it was sent
    bool starved, rests, asked;
    double cached;
    Piece pieces[PIECES];
    int pieces_n, parts_n;
    double length, parts[PARTS][2];
    double wide, tall;      // the room for it
    Canvas *canvas;
};

static void fail(Film *f, const char *why);
static void jump(Film *f);

static void note(Film *f, const char *line) {
    if (f->said_n == SAID) { memmove(f->said[0], f->said[1], (SAID - 1) * LINE); f->said_n--; }
    char *to = f->said[f->said_n++];
    snprintf(to, LINE, "%s", line);
    to[strcspn(to, "\r\n")] = 0;
}

static void fail(Film *f, const char *why) {
    note(f, why);
    f->why[0] = 0;
    for (int i = 0; i < f->said_n; i++) { if (i) strcat(f->why, " "); strcat(f->why, f->said[i]); }
    f->state = BROKEN;
    film_play(f, false);
}

static void tell(Film *f, const char *a, const char *b, const char *c, const char *d) {
    if (f->mpv) mpv.command_async(f->mpv, 0, (const char *[]){a, b, c, d, NULL});
}
static void set(Film *f, const char *name, double value) {
    if (f->mpv) mpv.set_property_async(f->mpv, 0, name, MPV_FORMAT_DOUBLE, &value);
}

static void divide(Film *f, const double *cuts, int count) {
    f->pieces[0] = (Piece){0, 0, INFINITY};
    f->pieces_n = 1;
    if (!count) return;
    // It may be a little longer than its site says.
    double line = f->pieces[0].end = ceil(f->length) + 2, film = 0;
    for (int i = 0; i <= count && f->pieces_n < PIECES; i++) {
        double end = i < count && f->pieces_n < PIECES - 1 ? cuts[2 * i] : INFINITY;
        if (end - film > 0.05 && film < f->length - 1) { f->pieces[f->pieces_n++] = (Piece){line, film, end}; line += end - film; }
        if (i < count) film = cuts[2 * i + 1];
    }
}

// Adds all pieces of what lies at `url`, as mpv reads them.
static void add_line(Film *f, Bytes *to, const char *url) {
    char more[96];
    for (int i = 0; i < f->pieces_n; i++) {
        Piece p = f->pieces[i];
        add(to, more, (size_t)snprintf(more, sizeof more, "%s%%%zu%%", i ? ";" : "", strlen(url)));
        add(to, url, strlen(url));
        add(to, more, (size_t)(isinf(p.end) ? snprintf(more, sizeof more, ",%.6f", p.film) : snprintf(more, sizeof more, ",%.6f,%.6f", p.film, p.end - p.film)));
    }
}

// The piece that has a place of the film: one that plays, or else the whole of it.
static Piece piece_at(Film *f, double film) {
    for (int i = 1; i < f->pieces_n; i++) if (film >= f->pieces[i].film && film < f->pieces[i].end) return f->pieces[i];
    return f->pieces[0];
}

// The place in the film of one on the line.
static double film_at(Film *f, double line) {
    int i = f->pieces_n - 1;
    while (i > 0 && line < f->pieces[i].line - 0.001) i--;
    return line - f->pieces[i].line + f->pieces[i].film;
}

static char *copy(const char *s) { return text((const uint8_t *)s, strlen(s)); }

Film *film_open(const char *video, const char *audio, const char *headers, const char *source, double ready_at, double length, const double *cuts, int count) {
    Film *f = calloc(1, sizeof *f);
    if (!f) return NULL;
    f->source = copy(source);
    f->length = length;
    f->state = LOADING;
    f->wanted = f->target = -1;
    divide(f, cuts, count);
    bool web = !strncmp(video, "http", 4);

    char missing[LINE];
    if (!load_mpv(missing, sizeof missing)) { fail(f, missing); return f; }
    f->mpv = mpv.create();
    if (!f->mpv) { fail(f, "mpv could not be started"); return f; }
    const char *options[][2] = {
        {"config", "no"}, {"ytdl", "no"}, {"pause", "yes"}, {"keep-open", "yes"},
        {"hr-seek", "yes"}, {"sid", "no"}, {"osd-level", "0"}, {"input-media-keys", "no"}, {"audio-client-name", "Klisha"},
        // What changes the speed of the sound stays in, for putting it in and taking it out clicks. And sound that is already on its
        // way plays on at the old speed, while the picture has the new one, so little is.
        {"af", "scaletempo2"}, {"audio-buffer", "0.1"},
        // Its own scripts, for windows that it draws itself.
        {"load-stats-overlay", "no"}, {"load-console", "no"}, {"load-select", "no"}, {"load-positioning", "no"}, {"load-commands", "no"}, {"load-context-menu", "no"},
        {"load-auto-profiles", "no"}, {"load-osd-console", "no"}, {"osc", "no"},
        // Nor the subtitles that lie next to a film, for which it goes through the whole folder.
        {"autoload-files", "no"},
        // YouTube slows one long request to a crawl, but not many short ones.
        {"curl-max-request-size", "4000000"},
        {"cache", web ? "yes" : "auto"}, {"demuxer-max-bytes", AHEAD}, {"demuxer-max-back-bytes", BEHIND}, {"demuxer-donate-buffer", "no"},
    };
    // One that this mpv does not know is one that it does not need.
    for (size_t i = 0; i < sizeof options / sizeof *options; i++) mpv.set_option_string(f->mpv, options[i][0], options[i][1]);
    canvas_options(f->mpv);
    if (f->pieces_n > 1) {
        char start[32];
        snprintf(start, sizeof start, "%.6f", f->pieces[1].line);
        mpv.set_option_string(f->mpv, "start", start);
    }
    mpv.request_log_messages(f->mpv, "error");
    int bad = mpv.initialize(f->mpv);
    const char *wrong = bad < 0 ? mpv.error_string(bad) : NULL;
    if (!wrong) f->canvas = canvas_open(f->mpv, &wrong);
    if (!f->canvas) {
        fail(f, wrong);
        mpv.terminate_destroy(f->mpv);
        f->mpv = NULL;
        return f;
    }

    mpv.observe_property(f->mpv, DURATION, "duration", MPV_FORMAT_DOUBLE);
    mpv.observe_property(f->mpv, TIME, "time-pos", MPV_FORMAT_DOUBLE);
    mpv.observe_property(f->mpv, ENDED, "eof-reached", MPV_FORMAT_FLAG);
    mpv.observe_property(f->mpv, STARVED, "paused-for-cache", MPV_FORMAT_FLAG);
    mpv.observe_property(f->mpv, WIDTH, "dwidth", MPV_FORMAT_DOUBLE);
    mpv.observe_property(f->mpv, HEIGHT, "dheight", MPV_FORMAT_DOUBLE);
    mpv.observe_property(f->mpv, RATE, "container-fps", MPV_FORMAT_DOUBLE);
    if (web) mpv.observe_property(f->mpv, CACHE, "demuxer-cache-state", MPV_FORMAT_NODE);
    for (const char *line = headers; *line;) {
        size_t n = strcspn(line, "\r\n");
        char *one = text((const uint8_t *)line, n);
        if (n && one) tell(f, "change-list", "http-header-fields", "append", one);
        free(one);
        line += n + strspn(line + n, "\r\n");
    }
    Bytes all = {0};
    if (web) { add(&all, "edl://", 6); add_line(f, &all, video); } else add(&all, video, strlen(video));
    // Its sound shares the memory of the picture then.
    if (*audio) { add(&all, ";!new_stream;", 13); add_line(f, &all, audio); }
    // YouTube gives nothing out before the time it tells, which is as long as its ads. `film_listen` loads it then.
    f->video = (char *)all.p;
    f->ready_at = ready_at;
    film_listen(f);
    return f;
}

void film_close(Film *f) {
    if (!f) return;
    film_play(f, false);
    canvas_close(f->canvas);
    free(f->source);
    free(f->video);
    free(f);
}

// Has it drawn as large as there is room for.
static void measure(Film *f) {
    if (!f->canvas || f->width < 1 || f->height < 1 || f->wide < 1 || f->tall < 1) return;
    double by = fmin(f->wide / f->width, f->tall / f->height);
    canvas_fit(f->canvas, f->width * by, f->height * by, by);
}

static void learn(Film *f, uint64_t what, double x) {
    switch (what) {
        case DURATION: f->duration = isinf(f->pieces[f->pieces_n - 1].end) ? film_at(f, x) : f->length; break;
        case TIME: if (f->follows && !film_seeking(f)) f->at = film_at(f, x); break;
        case STARVED: f->starved = x != 0; break;
        case RATE: f->rate = x; break;
        case ENDED:
            // It has paused by itself.
            if (x != 0 && f->playing && !film_seeking(f)) { film_play(f, false); f->follows = false; f->at = f->duration; }
            break;
        case WIDTH: f->width = x; measure(f); break;
        case HEIGHT: f->height = x; measure(f); break;
        default: break;
    }
}

static const mpv_node *entry(const mpv_node *map, const char *key) {
    if (map->format == MPV_FORMAT_NODE_MAP)
        for (int i = 0; i < map->u.list->num; i++) if (!strcmp(map->u.list->keys[i], key)) return &map->u.list->values[i];
    return NULL;
}

static void learn_parts(Film *f, const mpv_node *cache) {
    f->parts_n = 0;
    const mpv_node *all = entry(cache, "seekable-ranges");
    if (!all || all->format != MPV_FORMAT_NODE_ARRAY) return;
    for (int i = 0; i < all->u.list->num; i++) {
        const mpv_node *from = entry(&all->u.list->values[i], "start"), *to = entry(&all->u.list->values[i], "end");
        if (!from || !to || from->format != MPV_FORMAT_DOUBLE || to->format != MPV_FORMAT_DOUBLE) continue;
        for (int k = 0; k < f->pieces_n && f->parts_n < PARTS; k++) {
            Piece p = f->pieces[k];
            double a = fmax(from->u.double_ - p.line + p.film, p.film), b = fmin(to->u.double_ - p.line + p.film, p.end);
            if (b > a) { f->parts[f->parts_n][0] = a; f->parts[f->parts_n++][1] = b; }
        }
    }
}

void film_listen(Film *f) {
    if (!f || !f->mpv) return;
    if (f->video && wall() >= f->ready_at) { tell(f, "loadfile", f->video, NULL, NULL); free(f->video); f->video = NULL; }
    for (;;) {
        mpv_event *e = mpv.wait_event(f->mpv, 0);
        canvas_hears(f->canvas, e);
        switch (e->event_id) {
            case MPV_EVENT_NONE: return;
            case MPV_EVENT_PLAYBACK_RESTART:
                // Its picture is ready, at the beginning or where it was sent.
                if (f->state == LOADING) f->state = READY;
                f->target = -1;
                jump(f);
                break;
            case MPV_EVENT_GET_PROPERTY_REPLY: {
                if (e->reply_userdata != CACHE) break;
                const mpv_node *bytes = e->error < 0 ? NULL : entry(((mpv_event_property *)e->data)->data, "total-bytes");
                f->cached = bytes && bytes->format == MPV_FORMAT_INT64 ? (double)bytes->u.int64 : 0;
                f->asked = false;
                break;
            }
            case MPV_EVENT_COMMAND_REPLY:
                if (e->error < 0 && f->target >= 0) { f->target = -1; jump(f); }
                break;
            case MPV_EVENT_END_FILE: {
                mpv_event_end_file *end = e->data;
                if (end->reason == MPV_END_FILE_REASON_ERROR) fail(f, mpv.error_string(end->error));
                break;
            }
            case MPV_EVENT_LOG_MESSAGE: note(f, ((mpv_event_log_message *)e->data)->text); break;
            case MPV_EVENT_PROPERTY_CHANGE: {
                mpv_event_property *p = e->data;
                if (p->format == MPV_FORMAT_DOUBLE) learn(f, e->reply_userdata, *(double *)p->data);
                else if (p->format == MPV_FORMAT_FLAG) learn(f, e->reply_userdata, *(int *)p->data);
                else if (p->format == MPV_FORMAT_NODE) learn_parts(f, p->data);
                break;
            }
            default: break;
        }
    }
}

const char *film_source(Film *f) { return f ? f->source : ""; }
State film_state(Film *f) { return f ? f->state : 0; }
const char *film_why(Film *f) { return f ? f->why : ""; }
double film_duration(Film *f) { return f ? f->duration : 0; }
double film_width(Film *f) { return f ? f->width : 0; }
double film_height(Film *f) { return f ? f->height : 0; }
double film_time(Film *f) { return !f ? 0 : f->wanted >= 0 ? f->wanted : f->target >= 0 ? f->target : f->at; }
bool film_seeking(Film *f) { return f && (f->wanted >= 0 || f->target >= 0); }
bool film_waiting(Film *f) { return f && (f->state == LOADING || (f->playing && f->starved)); }
bool film_playing(Film *f) { return f && f->playing; }

int film_parts(Film *f, double (*out)[2], int room) {
    if (!f) return 0;
    int n = f->parts_n < room ? f->parts_n : room;
    memcpy(out, f->parts, (size_t)n * sizeof *out);
    return n;
}

// mpv says how much it has only when it is asked, so the next look knows what there is now.
double film_memory(Film *f) {
    if (!f || !f->mpv) return 0;
    if (!f->asked) f->asked = mpv.get_property_async(f->mpv, CACHE, "demuxer-cache-state", MPV_FORMAT_NODE) >= 0;
    return f->cached + canvas_memory(f->canvas) + SHOWS;
}

void film_play(Film *f, bool on) {
    if (!f || (on && f->state == BROKEN)) return;
    if (on != f->playing) keep_awake(on);
    f->playing = on;
    if (on) f->follows = true;
    int pause = !on;
    if (f->mpv) mpv.set_property_async(f->mpv, 0, "pause", MPV_FORMAT_FLAG, &pause);
}

void film_seek(Film *f, double at) {
    if (!f) return;
    f->wanted = fmax(0, at);
    jump(f);
}

// Dragging asks for far more jumps than the network can serve, so only the newest one waits.
static void jump(Film *f) {
    if (f->state != READY || f->target >= 0 || f->wanted < 0) return;
    f->target = f->at = f->wanted;
    f->wanted = -1;
    f->follows = f->playing;
    // mpv stops at the first picture that begins at the place or up to 5 ms before it. Wanted is the one that shows there.
    double to = f->rate > 0 ? f->target - 1 / f->rate + 0.006 : f->target;
    Piece p = piece_at(f, f->target);
    char where[32];
    // What comes after the whole film on the line is its beginning.
    if (f->pieces_n > 1) {
        snprintf(where, sizeof where, "%.6f", f->duration);
        tell(f, "set", "end", p.line > 0 ? "none" : where, NULL);
    }
    snprintf(where, sizeof where, "%.6f", fmax(0, to - p.film) + p.line);
    tell(f, "seek", where, "absolute+exact", NULL);
}

// mpv takes the cube of what it is told.
void film_loud(Film *f, double volume) { if (f) set(f, "volume", 100 * cbrt(volume)); }
void film_speed(Film *f, double speed) { if (f) set(f, "speed", speed); }

void film_fit(Film *f, double wide, double tall) {
    if (!f || (f->wide == wide && f->tall == tall)) return;
    f->wide = wide;
    f->tall = tall;
    measure(f);
}

void film_rest(Film *f, bool on) {
    if (!f) return;
    f->rests = on;
    if (on) film_play(f, false);
    tell(f, "set", "demuxer-max-bytes", on ? RESTING : AHEAD, NULL);
    tell(f, "set", "demuxer-max-back-bytes", on ? RESTING : BEHIND, NULL);
}

Canvas *film_canvas(Film *f) { return f ? f->canvas : NULL; }
