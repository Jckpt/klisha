#pragma once
#include <windows.h>
#include <unknwn.h>

// What `stage.c` needs of DirectComposition, whose own header is for C++ only. The names say nothing where nothing is called. Of
// two functions with one name the later one comes first, as the compiler of Microsoft has it.
typedef struct DVisual DVisual;
typedef struct DClip DClip;
typedef struct DTarget DTarget;
typedef struct DDevice DDevice;

#define BASE(T) HRESULT (WINAPI *QueryInterface)(T *, REFIID, void **); ULONG (WINAPI *AddRef)(T *); ULONG (WINAPI *Release)(T *);
typedef struct { float xx, xy, yx, yy, x, y; } DMatrix;

struct DVisual { const struct {
    BASE(DVisual)
    void *x1; HRESULT (WINAPI *SetOffsetX)(DVisual *, float);
    void *y1; HRESULT (WINAPI *SetOffsetY)(DVisual *, float);
    void *t1; HRESULT (WINAPI *SetTransform)(DVisual *, const DMatrix *);
    void *parent, *effect;
    HRESULT (WINAPI *SetBitmapInterpolationMode)(DVisual *, int);  // 0 takes the nearest point, 1 goes from one to the next
    void *border;
    HRESULT (WINAPI *SetClip)(DVisual *, DClip *); void *c2;
    HRESULT (WINAPI *SetContent)(DVisual *, IUnknown *);
    HRESULT (WINAPI *AddVisual)(DVisual *, DVisual *, BOOL above, DVisual *);  // with none to be above of, `FALSE` is on top
    HRESULT (WINAPI *RemoveVisual)(DVisual *, DVisual *);
} *v; };
struct DClip { const struct {
    BASE(DClip)
    struct { void *moving; HRESULT (WINAPI *set)(DClip *, float); } to[12];  // left, top, right, bottom, then across and down for each corner
} *v; };
struct DTarget { const struct { BASE(DTarget) HRESULT (WINAPI *SetRoot)(DTarget *, DVisual *); } *v; };
struct DDevice { const struct {
    BASE(DDevice)
    HRESULT (WINAPI *Commit)(DDevice *);
    void *wait, *statistics;
    HRESULT (WINAPI *CreateTargetForHwnd)(DDevice *, HWND, BOOL above, DTarget **);
    HRESULT (WINAPI *CreateVisual)(DDevice *, DVisual **);
    void *more[16];
    HRESULT (WINAPI *CreateRectangleClip)(DDevice *, DClip **);
} *v; };

static const GUID DDEVICE = {0xc37ea93a, 0xe7aa, 0x450d, {0xb1, 0x6f, 0x97, 0x46, 0xcb, 0x04, 0x07, 0xf3}};
STDAPI DCompositionCreateDevice(IUnknown *card, REFIID what, void **out);
