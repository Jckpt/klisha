// What is fetched from the web: signs of sites, sheets of small pictures, and what pages say. curl gets it, and ffmpeg, which is
// there for the exports, reads the pictures. Each is asked for on a thread of its own and waits here for the main one.
#include "web.h"
#include <ctype.h>
#include <stdlib.h>
#include <string.h>

typedef enum { FREE, COMING, HERE, NOTHING } Stage;
typedef enum { PAGE, PICTURE, SIGN } Kind;
typedef struct { Kind kind; Stage stage; char *name, *headers; Bytes data; int w, h; uint64_t used; } Thing;

enum { THINGS = 64, AT_ONCE = 8, SIDE = 32 };  // the last is `SIGN` in player.blood
static const size_t MOST_PAGE = 4 << 20, MOST_PICTURE = 64 << 20;
static const double MONTH = 30 * 86400;
static Thing g_things[THINGS];
static Lock g_lock = LOCK_INIT;
static uint64_t g_turn;

static bool is_web(const char *address) { return !strncmp(address, "https://", 8) || !strncmp(address, "http://", 7); }

// What lies at `address`, and with `at` also where that was in the end.
static bool fetch(const char *address, Bytes *out, char *at, size_t room) {
    if (!is_web(address)) return false;
    const char *args[] = {"curl", "-fsSL", "--proto", "=http,https", "--max-time", "20", "--max-filesize", "4000000", "-A", "Mozilla/5.0", "-w", at ? "\n%{url_effective}" : "", "--", address, NULL};
    if (!run(args, out, MOST_PAGE)) { drop(out); return false; }
    if (!at) return true;
    size_t n = out->n;
    while (n && out->p[n - 1] != '\n') n--;
    snprintf(at, room, "%s", (char *)out->p + n);
    out->n = n ? n - 1 : 0;
    out->p[out->n] = 0;
    return true;
}

// Reads a picture with ffmpeg, which says how large it is before its RGBA. With `side` it is made to fit a square.
static bool read_picture(const char *address, const char *headers, int side, Bytes *out, int *w, int *h) {
    if (!is_web(address)) return false;
    char fit[160];
    snprintf(fit, sizeof fit, "scale=%d:%d:force_original_aspect_ratio=decrease:flags=area,format=rgba,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=black@0", side, side, side, side);
    const char *args[32] = {"ffmpeg", "-v", "error", "-nostdin", "-rw_timeout", "20000000", "-protocol_whitelist", "http,https,tcp,tls,crypto,httpproxy"};
    int n = 8;
    if (*headers) { args[n++] = "-headers"; args[n++] = headers; }
    args[n++] = "-i"; args[n++] = address; args[n++] = "-frames:v"; args[n++] = "1";
    if (side) { args[n++] = "-vf"; args[n++] = fit; }
    for (const char *const *a = (const char *[]){"-c:v", "pam", "-pix_fmt", "rgba", "-f", "image2pipe", "-", NULL}; *a; a++) args[n++] = *a;
    Bytes all = {0};
    char *end = run(args, &all, MOST_PICTURE) && all.n > 3 && !memcmp(all.p, "P7\n", 3) ? strstr((char *)all.p, "ENDHDR\n") : NULL;
    char *wide = end ? strstr((char *)all.p, "WIDTH ") : NULL, *high = end ? strstr((char *)all.p, "HEIGHT ") : NULL;
    *w = wide && wide < end ? atoi(wide + 6) : 0;
    *h = high && high < end ? atoi(high + 7) : 0;
    size_t from = end ? (size_t)(end + 7 - (char *)all.p) : 0;
    bool good = *w > 0 && *h > 0 && *w <= 8192 && *h <= 8192 && all.n - from >= (size_t)*w * (size_t)*h * 4;
    if (good) add(out, all.p + from, (size_t)*w * (size_t)*h * 4);
    drop(&all);
    return good && out->p;
}

static bool starts(const char *s, const char *with) {
    for (; *with; s++, with++) if (tolower((unsigned char)*s) != *with) return false;
    return true;
}

// The value of `name` in a tag that ends at `end`.
static bool value_of(const char *tag, const char *end, const char *name, char *out, size_t room) {
    size_t n = strlen(name);
    for (const char *p = tag; p + n < end; p++) {
        if (!isspace((unsigned char)p[-1]) || !starts(p, name)) continue;
        const char *q = p + n;
        while (q < end && isspace((unsigned char)*q)) q++;
        if (*q++ != '=') continue;
        while (q < end && isspace((unsigned char)*q)) q++;
        char close = *q == '"' || *q == '\'' ? *q++ : 0;
        size_t k = 0;
        for (; q < end && (close ? *q != close : !isspace((unsigned char)*q)); q++) {
            if (k + 1 < room) out[k++] = *q;
            if (!strncmp(q, "&amp;", 5)) q += 4;
        }
        out[k] = 0;
        return k > 0;
    }
    return false;
}

// The icon a page at `at` names for itself.
static bool icon_in(const char *page, const char *at, char *out, size_t room) {
    for (const char *p = page; (p = strchr(p, '<')); p++) {
        if (!starts(p, "<link")) continue;
        const char *end = strchr(p, '>');
        if (!end) return false;
        char rel[64], href[2048];
        if (!value_of(p + 5, end, "rel", rel, sizeof rel) || !(starts(rel, "icon") || starts(rel, "shortcut icon"))) continue;
        if (!value_of(p + 5, end, "href", href, sizeof href)) continue;
        const char *host = strstr(at, "://");
        if (!host) return false;
        host += 3;
        size_t root = (size_t)(host - at) + strcspn(host, "/?#");
        const char *last = strrchr(at + root, '/');
        if (is_web(href)) snprintf(out, room, "%s", href);
        else if (!strncmp(href, "//", 2)) snprintf(out, room, "%.*s%s", (int)(host - 2 - at), at, href);
        else if (*href == '/') snprintf(out, room, "%.*s%s", (int)root, at, href);
        else snprintf(out, room, "%.*s/%s", (int)(last ? (size_t)(last - at) : root), at, href);
        return true;
    }
    return false;
}

// Where the sign of a site is kept, so that it is there at once the next time.
static bool sign_file(const char *site, char *out, size_t room) {
    char folder[1024];
    if (!cache_folder(folder, sizeof folder)) return false;
    size_t n = strlen(folder);
    snprintf(folder + n, sizeof folder - n, SLASH "signs");
    if (!make_folder(folder)) return false;
    return snprintf(out, room, "%s" SLASH "%s", folder, site) < (int)room;
}

static bool get_sign(const char *site, Bytes *out) {
    char file[1280], address[2100], at[2048];
    int w, h;
    bool keeps = sign_file(site, file, sizeof file);
    double age = keeps ? file_age(file) : -1;
    if (age >= 0 && age < MONTH) {
        uint8_t px[SIDE * SIDE * 4 + 1];
        FILE *f = open_file(file, "rb");
        size_t n = f ? fread(px, 1, sizeof px, f) : 0;
        if (f) fclose(f);
        if (n == SIDE * SIDE * 4) return add(out, px, n);
    }
    snprintf(address, sizeof address, "https://%s/favicon.ico", site);
    bool good = read_picture(address, "", SIDE, out, &w, &h);
    if (!good) {
        Bytes page = {0};
        snprintf(address, sizeof address, "https://%s/", site);
        good = fetch(address, &page, at, sizeof at) && icon_in((char *)page.p, at, address, sizeof address) && read_picture(address, "", SIDE, out, &w, &h);
        drop(&page);
    }
    FILE *f = good && keeps ? open_file(file, "wb") : NULL;
    if (f) { fwrite(out->p, 1, out->n, f); fclose(f); }
    return good;
}

static void get(void *with) {
    Thing *t = with;
    Bytes data = {0};
    int w = 0, h = 0;
    bool good = t->kind == PAGE ? fetch(t->name, &data, NULL, 0) : t->kind == SIGN ? get_sign(t->name, &data) : read_picture(t->name, t->headers, 0, &data, &w, &h);
    if (!good) drop(&data);
    lock(&g_lock);
    t->data = data;
    t->w = w;
    t->h = h;
    t->stage = good ? HERE : NOTHING;
    unlock(&g_lock);
}

// Finds a thing, or has it fetched. What is handed out stays until the next call.
static const Thing *ask(Kind kind, const char *name, const char *headers) {
    const Thing *found = NULL;
    Thing *place = NULL;
    int coming = 0;
    lock(&g_lock);
    for (int i = 0; i < THINGS; i++) {
        Thing *t = &g_things[i];
        if (t->stage == COMING) coming++;
        if (t->stage != FREE && t->kind == kind && !strcmp(t->name, name)) { t->used = ++g_turn; found = t; break; }
        if (t->stage != COMING && (!place || t->used < place->used)) place = t;
    }
    if (found) { if (found->stage != HERE) found = NULL; }
    else if (place && coming < AT_ONCE) {
        free(place->name);
        free(place->headers);
        drop(&place->data);
        *place = (Thing){.kind = kind, .stage = COMING, .name = text((const uint8_t *)name, strlen(name)), .headers = text((const uint8_t *)headers, strlen(headers)), .used = ++g_turn};
        if (!thread(get, place)) place->stage = NOTHING;
    }
    unlock(&g_lock);
    return found;
}

bool web_picture(const char *address, const char *headers, Picture *out) {
    const Thing *t = *address ? ask(PICTURE, address, headers) : NULL;
    if (t) *out = (Picture){t->data.p, t->w, t->h};
    return t;
}

// Copies the icon of a site into `out`, or returns 0 while there is none.
int32_t klisha_sign(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    char *site = text(p, n);
    // It becomes the name of a file and a part of an address.
    bool plain = site && *site && *site != '.' && *site != '-' && strlen(site) < 254 && strspn(site, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-") == strlen(site);
    const Thing *t = plain ? ask(SIGN, site, "") : NULL;
    free(site);
    return t && hand_over(t->data.p, t->data.n, out, room) > 0;
}

// What the web says at a place, or nothing while it has not answered.
int64_t klisha_page(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    char *at = text(p, n);
    const Thing *t = at ? ask(PAGE, at, "") : NULL;
    free(at);
    return t ? hand_over(t->data.p, t->data.n, out, room) : 0;
}
