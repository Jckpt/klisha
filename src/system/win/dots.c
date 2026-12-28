#include "dots.h"
#include <d3dcompiler.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static const char BAR[] =
    // In which order the dots of a square of 8 by 8 are lit.
    "float bar(uint2 dot) {\n"
    "    uint order = 0;\n"
    "    for (uint i = 0; i < 3; i++) order = order << 2 | (((dot.x ^ dot.y) >> i & 1) << 1) | (dot.y >> i & 1);\n"
    "    return (float(order) + 0.5) / 64.0;\n"
    "}\n";

static const char SMOKE[] =
    "cbuffer Moment : register(b0) { float2 box; float time, seen, dawn, grain; };\n"
    "Texture2D<float> still : register(t0);\n"
    "SamplerState soft : register(s0);\n"
    "float4 corner(uint i : SV_VertexID) : SV_Position { return float4(i == 2 ? 3 : -1, i == 1 ? 3 : -1, 0, 1); }\n"
    "float chance(uint x, uint y) {\n"
    "    uint h = x * 374761393u + y * 668265263u;\n"
    "    h = (h ^ (h >> 13)) * 1274126177u;\n"
    "    return float((h ^ (h >> 16)) & 0xffffu) / 65535.0;\n"
    "}\n"
    "float cloud(float2 at) {\n"
    "    uint2 i = uint2(at);\n"
    "    float2 u = smoothstep(0.0, 1.0, frac(at));\n"
    "    return lerp(lerp(chance(i.x, i.y), chance(i.x + 1, i.y), u.x), lerp(chance(i.x, i.y + 1), chance(i.x + 1, i.y + 1), u.x), u.y);\n"
    "}\n"
    "float4 dots(float4 at : SV_Position) : SV_Target {\n"
    "    float least = bar(uint2(at.xy));\n"
    "    if (smoothstep(0.0, 1.0, dawn) > least) return 0;\n"
    "    float2 p = at.xy * grain;\n"
    "    float2 q = p * float2(0.008, 0.013) + float2((3600.0 - time) * 0.09, time * 0.05);\n"
    "    float dense = 0.75 * smoothstep(0.38, 0.85, 0.65 * cloud(q) + 0.35 * cloud(q * 2.1 + float2(7, 3)));\n"
    "    if (seen > 0) {\n"
    // As large as it fits, and black beside it.
    "        float2 all = float2(320, 180);\n"
    "        float2 in_ = (p - box / 2) / (min(box.x / all.x, box.y / all.y) * all) + 0.5;\n"
    "        dense = lerp(dense, still.SampleLevel(soft, in_, 0) * 0.95 + 0.12 * (dense - 0.3), seen);\n"
    "    }\n"
    "    return float4((dense > least ? lerp(61.0, 138.0, seen) / 255.0 : 0.0).xxx, 1);\n"
    "}\n";

static const char COATS[] =
    "struct Tab { float left, wide, part, soak, pours, gleam; uint ground, fill; };\n"
    "cbuffer All : register(b0) { Tab tabs[64]; float2 room; };\n"
    "struct Spot { float4 at : SV_Position; float2 p : P; nointerpolation uint tab : TAB; };\n"
    "Spot corner(uint i : SV_VertexID, uint n : SV_InstanceID) {\n"
    "    Spot s;\n"
    "    s.p = float2(i & 1, i >> 1) * float2(tabs[n].wide, room.y);\n"
    "    s.at = float4((tabs[n].left + s.p.x) / room.x * 2 - 1, 1 - s.p.y / room.y * 2, 0, 1);\n"
    "    s.tab = n;\n"
    "    return s;\n"
    "}\n"
    "float3 ink(uint hex) { return float3(hex >> 16 & 255, hex >> 8 & 255, hex & 255) / 255.0; }\n"
    // How dense a line `w` long is at `x` when it is filled as far as `part`. Its end falls apart over `soft` points.
    "float filled(float part, float w, float soft, float x) {\n"
    "    float end = part * (w + soft);\n"
    "    return part >= 1 ? 1 : 1 - smoothstep(end - soft, end, x);\n"
    "}\n"
    "float4 dots(Spot s) : SV_Target {\n"
    "    Tab t = tabs[s.tab];\n"
    "    float2 mid = float2(t.wide, room.y) / 2, q = abs(s.p - mid) - mid + 8;\n"
    "    float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 8;\n"
    "    float cover = saturate(0.5 - edge / fwidth(s.p.x));\n"
    "    uint2 big = uint2(max(s.p, 0.0) / 2), tiny = uint2(max(s.p, 0.0));\n"
    "    float x = (float(big.x) + 0.5) * 2;\n"
    "    float3 c = ink(t.ground);\n"
    "    if (t.part >= 0 && filled(t.part, t.wide, 44, x) > bar(big)) c = ink(t.fill);\n"
    "    if ((t.pours > 0 ? filled(t.soak, t.wide, 60, x) : t.soak) > bar(big)) {\n"
    // A gleam runs slanted over the green, in dots half as wide.
    "        float2 d = float2(tiny) + 0.5;\n"
    "        float far = d.x + d.y * 0.8 - (t.gleam * 340 - 50);\n"
    "        c = ink(1.1 * exp(-far * far / 1352) - 0.03 > bar(tiny) ? 0x26803f : 0x17492a);\n"
    "    }\n"
    "    return float4(c * cover, cover);\n"
    "}\n";

typedef struct { float w, h, time, seen, dawn, grain, pad[2]; } Moment;
typedef struct { float left, wide, part, soak, pours, gleam; uint32_t ground, fill; } Tab;
typedef struct { Tab tabs[TABS]; float w, h, pad[2]; } Row;

// Something that is drawn: its two shaders, what they know, and where it goes.
typedef struct { ID3D11VertexShader *corner; ID3D11PixelShader *dots; ID3D11Buffer *knows; IDXGISwapChain1 *chain; int w, h; } Way;

static ID3D11Device *g_card;
static ID3D11DeviceContext *g_pen;
static IDXGIFactory2 *g_makes;
static ID3D11Texture2D *g_still;
static ID3D11ShaderResourceView *g_still_seen;
static ID3D11SamplerState *g_soft;
static Way g_smoke, g_coats;

static ID3DBlob *compile(const char *shader, const char *name, const char *kind) {
    char all[8192];
    int n = snprintf(all, sizeof all, "%s%s", BAR, shader);
    ID3DBlob *out = NULL, *wrong = NULL;
    D3DCompile(all, (SIZE_T)n, NULL, NULL, NULL, name, kind, 0, 0, &out, &wrong);
    if (wrong) { OutputDebugStringA(ID3D10Blob_GetBufferPointer(wrong)); ID3D10Blob_Release(wrong); }
    return out;
}

static IDXGISwapChain1 *new_chain(int w, int h) {
    DXGI_SWAP_CHAIN_DESC1 how = {
        .Width = (UINT)w, .Height = (UINT)h, .Format = DXGI_FORMAT_B8G8R8A8_UNORM, .SampleDesc = {1, 0}, .BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT,
        .BufferCount = 2, .Scaling = DXGI_SCALING_STRETCH, .SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD, .AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED,
    };
    IDXGISwapChain1 *chain = NULL;
    IDXGIFactory2_CreateSwapChainForComposition(g_makes, (IUnknown *)g_card, &how, NULL, &chain);
    return chain;
}

static bool new_way(Way *w, const char *shader, UINT knows) {
    ID3DBlob *corner = compile(shader, "corner", "vs_4_0"), *dots = compile(shader, "dots", "ps_4_0");
    D3D11_BUFFER_DESC room = {.ByteWidth = knows, .BindFlags = D3D11_BIND_CONSTANT_BUFFER};
    bool good = corner && dots
        && SUCCEEDED(ID3D11Device_CreateVertexShader(g_card, ID3D10Blob_GetBufferPointer(corner), ID3D10Blob_GetBufferSize(corner), NULL, &w->corner))
        && SUCCEEDED(ID3D11Device_CreatePixelShader(g_card, ID3D10Blob_GetBufferPointer(dots), ID3D10Blob_GetBufferSize(dots), NULL, &w->dots))
        && SUCCEEDED(ID3D11Device_CreateBuffer(g_card, &room, NULL, &w->knows));
    if (corner) ID3D10Blob_Release(corner);
    if (dots) ID3D10Blob_Release(dots);
    w->w = w->h = 8;
    w->chain = good ? new_chain(8, 8) : NULL;
    return w->chain;
}

// Takes the chain to a new size and gets where to draw. To be released.
static ID3D11RenderTargetView *begin(IDXGISwapChain1 *chain, const float *ground) {
    ID3D11Texture2D *to = NULL;
    ID3D11RenderTargetView *seen = NULL;
    if (FAILED(IDXGISwapChain1_GetBuffer(chain, 0, &IID_ID3D11Texture2D, (void **)&to))) return NULL;
    ID3D11Device_CreateRenderTargetView(g_card, (ID3D11Resource *)to, NULL, &seen);
    ID3D11Texture2D_Release(to);
    if (seen) ID3D11DeviceContext_ClearRenderTargetView(g_pen, seen, ground);
    return seen;
}

IDXGISwapChain1 *dots_plain(uint32_t rgb) {
    IDXGISwapChain1 *chain = new_chain(8, 8);
    float ink[4] = {(float)(rgb >> 16 & 255) / 255, (float)(rgb >> 8 & 255) / 255, (float)(rgb & 255) / 255, 1};
    ID3D11RenderTargetView *seen = chain ? begin(chain, ink) : NULL;
    if (seen) { ID3D11RenderTargetView_Release(seen); IDXGISwapChain1_Present(chain, 0, 0); }
    return chain;
}

static void draw(Way *way, int w, int h, const void *knows, D3D11_PRIMITIVE_TOPOLOGY shape, UINT corners, UINT count) {
    if (w != way->w || h != way->h) {
        ID3D11DeviceContext_ClearState(g_pen);
        if (FAILED(IDXGISwapChain1_ResizeBuffers(way->chain, 0, (UINT)w, (UINT)h, DXGI_FORMAT_UNKNOWN, 0))) return;
        way->w = w;
        way->h = h;
    }
    ID3D11RenderTargetView *to = begin(way->chain, (float[4]){0});
    if (!to) return;
    D3D11_VIEWPORT all = {0, 0, (float)w, (float)h, 0, 1};
    ID3D11DeviceContext_UpdateSubresource(g_pen, (ID3D11Resource *)way->knows, 0, NULL, knows, 0, 0);
    ID3D11DeviceContext_OMSetRenderTargets(g_pen, 1, &to, NULL);
    ID3D11DeviceContext_RSSetViewports(g_pen, 1, &all);
    ID3D11DeviceContext_IASetPrimitiveTopology(g_pen, shape);
    ID3D11DeviceContext_VSSetShader(g_pen, way->corner, NULL, 0);
    ID3D11DeviceContext_PSSetShader(g_pen, way->dots, NULL, 0);
    ID3D11DeviceContext_VSSetConstantBuffers(g_pen, 0, 1, &way->knows);
    ID3D11DeviceContext_PSSetConstantBuffers(g_pen, 0, 1, &way->knows);
    ID3D11DeviceContext_PSSetShaderResources(g_pen, 0, 1, &g_still_seen);
    ID3D11DeviceContext_PSSetSamplers(g_pen, 0, 1, &g_soft);
    if (count) ID3D11DeviceContext_DrawInstanced(g_pen, corners, count, 0, 0);
    ID3D11RenderTargetView_Release(to);
    IDXGISwapChain1_Present(way->chain, 1, 0);
}

// Everything below is under this lock, but for what is above, which only the thread touches once it runs.
static Lock g_lock = LOCK_INIT;
static Bell g_bell = CONDITION_VARIABLE_INIT;

// The smoke.

static const double DAWN = 0.7;  // how long a film takes to come through, in seconds
static struct {
    bool on, there, news;       // whether it is seen, whether there is a picture, and whether that is a new one
    int w, h, grain;
    double since, seen, last;   // when what is below began to show through, how far the picture is out, and when that was
    uint8_t still[STILL_W * STILL_H];
} g_mist;

void dots_smoke(bool on, int w, int h, int grain, double dawn) {
    lock(&g_lock);
    bool other = on != g_mist.on || (on && (w != g_mist.w || h != g_mist.h || (dawn != 0) != (g_mist.since != 0)));
    if (on && !g_mist.on) g_mist.last = 0;
    g_mist.on = on; g_mist.w = w; g_mist.h = h; g_mist.grain = grain; g_mist.since = dawn;
    if (other) bell_ring(&g_bell);
    unlock(&g_lock);
}

void dots_still(const uint8_t *grey, bool at_once) {
    lock(&g_lock);
    g_mist.there = grey;
    if (grey) { memcpy(g_mist.still, grey, sizeof g_mist.still); g_mist.news = true; }
    if (grey || at_once) g_mist.seen = grey && at_once;
    unlock(&g_lock);
}

// Returns how long it can wait for the next picture. Smoke is slow, and needs few.
static double smoke(double t) {
    double passed = g_mist.last ? t - g_mist.last : 0;
    g_mist.last = t;
    g_mist.seen = fmin(1, fmax(0, g_mist.seen + (g_mist.there ? passed / 0.9 : -passed / 0.3)));
    double dawn = g_mist.since ? fmin(1, (t - g_mist.since) / DAWN) : 0, seen = g_mist.seen;
    int grain = g_mist.grain, w = (g_mist.w + grain - 1) / grain, h = (g_mist.h + grain - 1) / grain;
    // The clouds are as large as on any other screen.
    float dot = 2;
    Moment m = {(float)g_mist.w / (float)grain * dot, (float)g_mist.h / (float)grain * dot, (float)fmod(t, 3600), (float)(seen * seen * (3 - 2 * seen)), (float)dawn, dot, {0}};
    if (g_mist.news) ID3D11DeviceContext_UpdateSubresource(g_pen, (ID3D11Resource *)g_still, 0, NULL, g_mist.still, STILL_W, 0);
    g_mist.news = false;
    unlock(&g_lock);
    if (w > 0 && h > 0) draw(&g_smoke, w, h, &m, D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST, 3, 1);
    lock(&g_lock);
    return (seen > 0 && seen < 1) || dawn > 0 ? 1 / 60.0 : 1 / 20.0;
}

// The tabs.

static const double GLEAM = 2.27;     // how long it takes from one gleam to the next, in seconds
static const double RESTS = 2.5;      // after so many times its length a spring stands still
enum { FULL = 0x484848, BROKE = 0x5a2224 };  // what an export fills its tab with, and one that failed

// These are the springs of `tabs.blood`: they slow down evenly and never go too far.
typedef struct { double to, off, speed, since, takes; } Spring;

static double pull(Spring s) { return 2 * 3.141592653589793 / s.takes; }
static double at(Spring s, double t) {
    t -= s.since;
    return t > s.takes * RESTS ? s.to : s.to + (s.off + (s.speed + pull(s) * s.off) * t) * exp(-pull(s) * t);
}
static bool moves(Spring s, double t) { return s.off != 0 && t - s.since <= s.takes * RESTS; }
static Spring rest(double to) { return (Spring){.to = to, .takes = 1}; }
static void aim(Spring *s, double to, double takes, double now) {
    if (to == s->to) return;
    double t = now - s->since, k = pull(*s), here = at(*s, now);
    double speed = moves(*s, now) ? (s->speed - k * (s->speed + k * s->off) * t) * exp(-k * t) : 0;
    *s = (Spring){to, here - to, speed, now, takes};
}

typedef struct { Coat coat; Spring left, wide, part, soak; double green; uint32_t fill; } Worn;
static struct { Worn all[TABS]; int count; double beat, w, scale; bool news; } g_worn;

static bool stirs(double t) {
    for (int i = 0; i < g_worn.count; i++) {
        const Worn *w = &g_worn.all[i];
        if (w->coat.kind == GREEN || moves(w->left, t) || moves(w->wide, t) || moves(w->part, t) || moves(w->soak, t)) return true;
    }
    return false;
}

void dots_coats(const Coat *list, int count, double beat, double wide, double scale) {
    lock(&g_lock);
    double t = now();
    bool slides = beat != g_worn.beat && beat != 0, other = wide != g_worn.w || scale != g_worn.scale;
    g_worn.beat = beat; g_worn.w = wide; g_worn.scale = scale;
    static Worn before[TABS];
    int had = g_worn.count;
    memcpy(before, g_worn.all, sizeof before);
    g_worn.count = 0;
    for (int i = 0; i < count && g_worn.count < TABS; i++) {
        Coat c = list[i];
        Worn w = {.coat = {.tab = -1}};
        for (int k = 0; k < had; k++) if (before[k].coat.tab == c.tab) w = before[k];
        bool fresh = w.coat.tab < 0;
        if (fresh && c.left < 0) continue;
        if (c.left < 0) { c = w.coat; c.wide = 0; }
        bool turns = c.kind != w.coat.kind;
        other = other || fresh || turns || c.left != w.coat.left || c.wide != w.coat.wide || c.part != w.coat.part || c.ground != w.coat.ground;
        if (fresh) {
            // One that is seen again looks as it did.
            w = (Worn){.left = rest(c.left), .wide = rest(c.wide), .part = rest(c.part), .soak = rest(c.kind == GREEN), .green = t, .fill = FULL};
        } else {
            if (slides || !c.wide) { aim(&w.left, c.left, 0.2, t); aim(&w.wide, c.wide, 0.2, t); }
            else if (c.left != w.coat.left || c.wide != w.coat.wide) { w.left = rest(c.left); w.wide = rest(c.wide); }
            if (c.kind == GREEN && turns) w.green = t;
            // An export that begins does so from the left, and one that is done stays full until the green is there.
            if (c.kind == FILLS && turns) w.part = rest(0);
            if (c.kind == FILLS || c.kind == FAILED) aim(&w.part, c.part, 0.4, t);
            else if (c.kind == GREEN && turns) w.part = rest(1);
            aim(&w.soak, c.kind == GREEN, c.kind == GREEN ? 0.7 : 0.5, t);
        }
        // One that is green or bare now goes on in the colour it had, until that has fallen apart.
        if (c.kind == FILLS || c.kind == FAILED) w.fill = c.kind == FAILED ? BROKE : FULL;
        w.coat = c;
        g_worn.all[g_worn.count++] = w;
    }
    if (other || g_worn.count != had) { g_worn.news = true; bell_ring(&g_bell); }
    unlock(&g_lock);
}

static void coats(double t) {
    static Row row;
    int count = g_worn.count, w = (int)round(g_worn.w * g_worn.scale), h = (int)round(COAT_H * g_worn.scale);
    for (int i = 0; i < count; i++) {
        const Worn *o = &g_worn.all[i];
        double soak = at(o->soak, t);
        row.tabs[i] = (Tab){(float)at(o->left, t), (float)fmax(0, at(o->wide, t)), o->coat.kind == BARE ? -1 : (float)at(o->part, t),
                            soak > 0.995 ? 1 : soak < 0.005 ? 0 : (float)soak, o->coat.kind == GREEN, (float)(fmod(fmax(0, t - o->green - 0.3), GLEAM) / GLEAM), o->coat.ground, o->fill};
    }
    row.w = (float)g_worn.w;
    row.h = COAT_H;
    g_worn.news = false;
    unlock(&g_lock);
    if (w > 0 && h > 0) draw(&g_coats, w, h, &row, D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP, 4, (UINT)count);
    lock(&g_lock);
}

static void paint(void *with) {
    (void)with;
    double next = 0;  // when the smoke is due
    lock(&g_lock);
    for (;;) {
        double t = now();
        bool tabs = g_worn.news || stirs(t);
        // Present waits for the screen, so that they move with it.
        if (tabs) coats(t);
        if (g_mist.on && t >= next) next = t + smoke(t);
        if (tabs) continue;
        double left = g_mist.on ? next - now() : INFINITY;
        if (left > 0) SleepConditionVariableSRW(&g_bell, &g_lock, isinf(left) ? INFINITE : (DWORD)(left * 1000) + 1, 0);
    }
}

IDXGISwapChain1 *dots_smoke_chain(void) { return g_smoke.chain; }
IDXGISwapChain1 *dots_coat_chain(void) { return g_coats.chain; }

bool dots_start(IDXGIAdapter1 *card) {
    if (FAILED(D3D11CreateDevice((IDXGIAdapter *)card, card ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, D3D11_SDK_VERSION, &g_card, NULL, &g_pen))) return false;
    D3D11_TEXTURE2D_DESC size = {.Width = STILL_W, .Height = STILL_H, .MipLevels = 1, .ArraySize = 1, .Format = DXGI_FORMAT_R8_UNORM, .SampleDesc = {1, 0}, .BindFlags = D3D11_BIND_SHADER_RESOURCE};
    // Black beside the picture.
    D3D11_SAMPLER_DESC soft = {.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR, .AddressU = D3D11_TEXTURE_ADDRESS_BORDER, .AddressV = D3D11_TEXTURE_ADDRESS_BORDER, .AddressW = D3D11_TEXTURE_ADDRESS_BORDER, .ComparisonFunc = D3D11_COMPARISON_NEVER};
    return SUCCEEDED(CreateDXGIFactory2(0, &IID_IDXGIFactory2, (void **)&g_makes))
        && SUCCEEDED(ID3D11Device_CreateTexture2D(g_card, &size, NULL, &g_still)) && SUCCEEDED(ID3D11Device_CreateShaderResourceView(g_card, (ID3D11Resource *)g_still, NULL, &g_still_seen))
        && SUCCEEDED(ID3D11Device_CreateSamplerState(g_card, &soft, &g_soft)) && new_way(&g_smoke, SMOKE, sizeof(Moment)) && new_way(&g_coats, COATS, sizeof(Row))
        && thread(paint, NULL);
}
