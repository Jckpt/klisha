// What lies under the window that Blood draws: its ground, the film, the smoke, and the coloured tabs. Windows puts them together
// on the graphics card (DirectComposition), so that a film that plays has neither Blood nor the processor draw anything.
#include "../desk/stage.h"
#include "../desk/web.h"
#include "dcomp.h"
#include "dots.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

extern void *ui_win_hwnd_for_host(uint64_t host);
HWND window_handle(void) { return ui_win_hwnd_for_host(g_window.host); }

// The card that a screen hangs on. To be released.
static IDXGIAdapter1 *card_of(HMONITOR on) {
    IDXGIFactory1 *all = NULL;
    IDXGIAdapter1 *card = NULL, *found = NULL;
    if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&all))) return NULL;
    for (UINT i = 0; !found && IDXGIFactory1_EnumAdapters1(all, i, &card) == S_OK; i++) {
        IDXGIOutput *screen = NULL;
        for (UINT k = 0; !found && IDXGIAdapter1_EnumOutputs(card, k, &screen) == S_OK; k++) {
            DXGI_OUTPUT_DESC d;
            if (SUCCEEDED(IDXGIOutput_GetDesc(screen, &d)) && d.Monitor == on) found = card;
            IDXGIOutput_Release(screen);
        }
        if (!found) IDXGIAdapter1_Release(card);
    }
    IDXGIFactory1_Release(all);
    return found;
}

static HMONITOR screen_of(HWND w) { return MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST); }

// Blood calls this one in place of Windows' own. It asks for the card that needs the least power, which in a computer with two of
// them may have no screen at all. Each picture of the window then went from one card to the other, and the window stood still for
// up to half a second at a time. The card with the screen gets it instead, as the film does.
HRESULT WINAPI D3D12CreateDevice(IUnknown *card, D3D_FEATURE_LEVEL least, REFIID what, void **out) {
    typedef HRESULT(WINAPI *Make)(IUnknown *, D3D_FEATURE_LEVEL, REFIID, void **);
    HMODULE library = LoadLibraryExW(L"d3d12.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    Make make = library ? (Make)(void *)GetProcAddress(library, "D3D12CreateDevice") : NULL;
    if (!make) return E_FAIL;
    // Not in place of one that is no card, but a program.
    IDXGIAdapter1 *asked = NULL, *better = NULL;
    DXGI_ADAPTER_DESC1 d;
    if (card && SUCCEEDED(IUnknown_QueryInterface(card, &IID_IDXGIAdapter1, (void **)&asked))) {
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(asked, &d)) && !(d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) better = card_of(MonitorFromPoint((POINT){0, 0}, MONITOR_DEFAULTTOPRIMARY));
        IDXGIAdapter1_Release(asked);
    }
    HRESULT made = better ? make((IUnknown *)better, least, what, out) : E_FAIL;
    if (better) IDXGIAdapter1_Release(better);
    return SUCCEEDED(made) ? made : make(card, least, what, out);
}

bool window_card(char *out, size_t room) {
    IDXGIAdapter1 *card = card_of(screen_of(window_handle()));
    DXGI_ADAPTER_DESC1 d;
    bool good = card && SUCCEEDED(IDXGIAdapter1_GetDesc1(card, &d));
    if (card) IDXGIAdapter1_Release(card);
    char *name = good ? narrow(d.Description) : NULL;
    if (name) snprintf(out, room, "%s", name);
    free(name);
    return good;
}

// A round box, black where nothing covers it, with a film in it and perhaps smoke on that.
typedef struct { DVisual *all, *black, *film; DClip *clip; } Box;

static DDevice *g_dcomp;
static DTarget *g_target;
static DVisual *g_root, *g_ground, *g_plate, *g_smoke, *g_coats;  // the plate lies behind the round corners of the small film
static Box g_big, g_small;
static bool g_ready;

static DVisual *visual(DVisual *in, IDXGISwapChain1 *content) {
    DVisual *v = NULL;
    if (FAILED(g_dcomp->v->CreateVisual(g_dcomp, &v))) return NULL;
    if (content) v->v->SetContent(v, (IUnknown *)content);
    if (in) in->v->AddVisual(in, v, FALSE, NULL);
    return v;
}

static bool new_box(Box *b, IDXGISwapChain1 *black) {
    b->all = visual(NULL, NULL);
    b->black = b->all ? visual(b->all, black) : NULL;
    b->film = b->all ? visual(b->all, NULL) : NULL;
    return b->film && b->black && SUCCEEDED(g_dcomp->v->CreateRectangleClip(g_dcomp, &b->clip)) && SUCCEEDED(b->all->v->SetClip(b->all, b->clip));
}

static bool set_up(HWND w) {
    IDXGIAdapter1 *card = card_of(screen_of(w));
    bool good = dots_start(card);
    if (card) IDXGIAdapter1_Release(card);
    if (!good || FAILED(DCompositionCreateDevice(NULL, &DDEVICE, (void **)&g_dcomp)) || FAILED(g_dcomp->v->CreateTargetForHwnd(g_dcomp, w, FALSE, &g_target))) return false;
    g_root = visual(NULL, NULL);
    return g_root;
}

static void place(DVisual *v, double x, double y, double across, double down) {
    v->v->SetOffsetX(v, (float)x);
    v->v->SetOffsetY(v, (float)y);
    v->v->SetTransform(v, &(DMatrix){(float)across, 0, 0, (float)down, 0, 0});
}

// Puts a box in its place, in pixels, with the film as large as it fits.
static void put(Box *b, double x, double y, double w, double h, double round, IDXGISwapChain1 *chain) {
    place(b->all, x, y, 1, 1);
    place(b->black, 0, 0, w / 8, h / 8);
    float to[12] = {0, 0, (float)w, (float)h};
    for (int i = 4; i < 12; i++) to[i] = (float)round;
    for (int i = 0; i < 12; i++) b->clip->v->to[i].set(b->clip, to[i]);
    DXGI_SWAP_CHAIN_DESC1 d;
    if (!chain || FAILED(IDXGISwapChain1_GetDesc1(chain, &d)) || !d.Width || !d.Height) return;
    double by = fmin(w / d.Width, h / d.Height);
    // Not a hair larger or smaller than it was drawn.
    if (fabs(by * d.Width - d.Width) < 1.5 && fabs(by * d.Height - d.Height) < 1.5) by = 1;
    place(b->film, floor((w - by * d.Width) / 2 + 0.5), floor((h - by * d.Height) / 2 + 0.5), by, by);
}

// How bright a picture is, with what is beside it black. The darkest becomes black and the brightest white, so that it can be
// made out in dots.
static void grey(const Picture *p, uint8_t *out) {
    memset(out, 0, STILL_W * STILL_H);
    double k = fmin((double)STILL_W / p->w, (double)STILL_H / p->h);
    int w = (int)fmax(1, p->w * k), h = (int)fmax(1, p->h * k), left = (STILL_W - w) / 2, top = (STILL_H - h) / 2;
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
        // All that falls on this point.
        int x0 = x * p->w / w, x1 = (x + 1) * p->w / w, y0 = y * p->h / h, y1 = (y + 1) * p->h / h;
        if (x1 <= x0) x1 = x0 + 1;
        if (y1 <= y0) y1 = y0 + 1;
        unsigned sum = 0, n = 0;
        for (int b = y0; b < y1; b++) for (int a = x0; a < x1; a++) {
            const uint8_t *c = p->px + ((size_t)b * (size_t)p->w + (size_t)a) * 4;
            sum += (c[0] * 54u + c[1] * 183u + c[2] * 19u) >> 8;
            n++;
        }
        out[(top + y) * STILL_W + left + x] = (uint8_t)(sum / n);
    }
    int count[256] = {0}, low = 0, high = 255;
    for (int i = 0; i < STILL_W * STILL_H; i++) count[out[i]]++;
    for (int sum = count[0]; low < 254 && sum < STILL_W * STILL_H / 50;) sum += count[++low];
    for (int sum = count[255]; high > low + 1 && sum < STILL_W * STILL_H / 50;) sum += count[--high];
    double most = high - low > 48 ? high - low : 48;  // one that is all of one tone stays so
    for (int i = 0; i < STILL_W * STILL_H; i++) out[i] = (uint8_t)(255 * fmin(1, fmax(0, (out[i] - low) / most)));
}

// The picture that comes out of the smoke. In another tab it is there at once.
static void still(int64_t tab, const char *name) {
    static int64_t of = -1;
    static char *had;
    static bool there;
    bool other = tab != of;
    if (!other && had && !strcmp(had, name) && (there || !*name)) return;
    if (other || !had || strcmp(had, name)) {
        free(had);
        had = text((const uint8_t *)name, strlen(name));
        of = tab;
        there = false;
        dots_still(NULL, other);
    }
    Picture p;
    static uint8_t all[STILL_W * STILL_H];
    if (*name && web_picture(name, "", &p) && p.w > 0 && p.h > 0) { grey(&p, all); dots_still(all, other); there = true; }
}

static const double DAWN = 0.7;  // as in `dots.c`
static double g_dawn = 1;        // how much of a film that comes after nothing shows, from 0 to 1
static bool g_dim;

// As `view.blood` has them: the popup for an export, and the small film in it, below its first row.
static const double EXPORT_W = 576, EXPORT_H = 240, ROW = 32, GAP = 12, SMALL_W = 270, SMALL_H = 152;

// The film that shows. It is kept here too, for its player may be closed before the next one has a picture.
static IDXGISwapChain1 *g_shown;
static void show(IDXGISwapChain1 *chain) {
    if (chain == g_shown) return;
    if (chain) IDXGISwapChain1_AddRef(chain);
    if (g_shown) IDXGISwapChain1_Release(g_shown);
    g_shown = chain;
}

void stage(const Scene *s) {
    static HWND on;
    static Film *film;
    static int64_t tab;
    static double lit;
    static bool with_little, smoked;
    static struct { double w, h, k, dawn; int screen; UINT cw, ch; void *chain; } was;
    HWND w = window_handle();
    if (!w) return;
    if (w != on) {
        on = w;
        IDXGISwapChain1 *ground, *black;
        g_ready = set_up(w) && (ground = dots_plain(0x0a0a0a)) && (black = dots_plain(0)) && (g_ground = visual(g_root, ground)) && (g_plate = visual(NULL, ground)) && new_box(&g_big, black) && new_box(&g_small, black)
            && (g_smoke = visual(g_big.all, dots_smoke_chain())) && (g_coats = visual(g_root, dots_coat_chain()));
        if (!g_ready) return;
        g_smoke->v->SetBitmapInterpolationMode(g_smoke, 0);
        g_root->v->AddVisual(g_root, g_big.all, FALSE, NULL);
        g_target->v->SetRoot(g_target, g_root);
    }
    if (!g_ready) return;

    // The film before stays until the new one can take its place, but not that of another tab.
    bool broken = film_state(s->film) == BROKEN;
    if (s->film != film || s->tab != tab) {
        if (s->tab != tab || !s->film) show(NULL);
        g_dawn = s->film && s->fresh && !g_shown ? 0 : 1;
        lit = 0;
        film = s->film;
        tab = s->tab;
    }
    if (broken) show(NULL); else if (s->film && !s->fresh) show(canvas_chain(film_canvas(s->film)));
    IDXGISwapChain1 *shown = g_shown;
    if (g_dawn < 1 && s->film && !s->fresh) { if (!lit) lit = now(); g_dawn = fmin(1, (now() - lit) / DAWN); }
    g_dim = s->film && !broken && g_dawn < 1;

    double k = g_window.scale, all_w = g_window.wide * k, all_h = g_window.tall * k;
    bool whole = s->screen == 3;
    double x = whole ? 0 : BESIDE * k, y = whole ? 0 : ABOVE * k, bw = whole ? all_w : all_w - 2 * x, bh = whole ? all_h : all_h - y - BESIDE * k;
    bool smokes = !s->screen || g_dim;
    int grain = (int)fmax(1, round(2 * k));
    still(s->tab, s->dusk);
    dots_smoke(smokes && !IsIconic(w), (int)bw, (int)bh, grain, s->screen ? lit : 0);

    // Nothing is told to Windows unless it is something new.
    DXGI_SWAP_CHAIN_DESC1 d = {0};
    if (shown) IDXGISwapChain1_GetDesc1(shown, &d);
    __typeof__(was) is = {all_w, all_h, k, 0, s->screen, d.Width, d.Height, shown};
    if (was.w == is.w && was.h == is.h && was.k == is.k && was.screen == is.screen && was.cw == is.cw && was.ch == is.ch && was.chain == is.chain && smoked == smokes) return;
    was = is;
    place(g_ground, 0, 0, all_w / 8, all_h / 8);
    g_big.film->v->SetContent(g_big.film, (IUnknown *)shown);
    put(&g_big, x, y, bw, bh, whole ? 0 : 8 * k, shown);
    place(g_smoke, 0, 0, grain, grain);
    g_smoke->v->SetContent(g_smoke, smokes ? (IUnknown *)dots_smoke_chain() : NULL);
    smoked = smokes;
    place(g_coats, 0, round((ABOVE - COAT_H) / 2 * k), 1, 1);
    bool little = s->screen == 2;
    g_small.film->v->SetContent(g_small.film, (IUnknown *)shown);
    if (little) {
        double left = round((floor(g_window.wide / 2) - EXPORT_W / 2) * k), top = round((floor(g_window.tall / 2) - EXPORT_H / 2 + ROW + GAP) * k), sw = round(SMALL_W * k), sh = round(SMALL_H * k);
        place(g_plate, left, top, sw / 8, sh / 8);
        put(&g_small, left, top, sw, sh, 6 * k, shown);
    }
    if (little != with_little) {
        with_little = little;
        DVisual *both[] = {g_plate, g_small.all};
        for (int i = 0; i < 2; i++) if (little) g_root->v->AddVisual(g_root, both[i], FALSE, NULL); else g_root->v->RemoveVisual(g_root, both[i]);
    }
    g_dcomp->v->Commit(g_dcomp);
}

// Whether a film was opened and does not show whole yet.
int32_t klisha_dim(void) { return g_dim; }

// The coloured tabs, six numbers for each, as `Coat` has them.
void klisha_coats(const double *p, uint64_t n, double beat) {
    Coat list[TABS];
    int count = (int)(n / 6 < TABS ? n / 6 : TABS);
    for (int i = 0; i < count; i++, p += 6) list[i] = (Coat){(int64_t)p[0], p[1], p[2], (Kind)p[3], p[4], (uint32_t)p[5]};
    if (g_ready) dots_coats(list, count, beat, g_window.wide, g_window.scale);
}
