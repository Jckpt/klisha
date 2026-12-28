#pragma once
#include "os.h"
#include <d3d11.h>
#include <dxgi1_4.h>

// The smoke that is in the place of a film until that shows, and the grounds of the tabs with an export, as `mac/dusk.m` and
// `mac/coat.m` have them. A thread of their own draws them on the graphics card, and only while they are seen and move.
// `card` is the one to draw on. Both chains are there from then on.
bool dots_start(IDXGIAdapter1 *card);
// A swap chain that is one colour everywhere. Only before the thread runs.
IDXGISwapChain1 *dots_plain(uint32_t rgb);

enum { STILL_W = 320, STILL_H = 180 };  // how large a picture in the smoke is kept
// Room for smoke `w` by `h` pixels large with dots of `grain`, or none. What is below shows through since `dawn`, or not when that is 0.
void dots_smoke(bool on, int w, int h, int grain, double dawn);
// A picture for the smoke, how bright it is everywhere, or NULL. With `now` it is there without coming out of it.
void dots_still(const uint8_t *grey, bool now);
IDXGISwapChain1 *dots_smoke_chain(void);

// What a tab has on: nothing, how far its export is, the same in red where that failed, or green because it is done.
typedef enum { BARE, FILLS, FAILED, GREEN } Kind;
typedef struct { int64_t tab; double left, wide; Kind kind; double part; uint32_t ground; } Coat;
enum { TABS = 64, COAT_H = 30 };
// The tabs there are now, in a bar `w` points wide.
void dots_coats(const Coat *list, int count, double beat, double w, double scale);
IDXGISwapChain1 *dots_coat_chain(void);
