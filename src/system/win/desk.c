// The window on Windows. Blood opens it and draws its buttons; here is what Blood does not tell of or do.
#include "os.h"
#include <ole2.h>
#include <shlobj.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <stdlib.h>
#include <string.h>

extern uint32_t blood_win_set_titlebar(void *hwnd, float high, uint32_t flags, const float *spots, uint32_t count);

static HWND g_win;

// Films and links that are dropped on the window.
static bool g_over, g_good;

static bool offers(IDataObject *data, CLIPFORMAT kind) {
    FORMATETC f = {kind, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    return IDataObject_QueryGetData(data, &f) == S_OK;
}
static CLIPFORMAT address(void) {
    static CLIPFORMAT kind;
    if (!kind) kind = (CLIPFORMAT)RegisterClipboardFormatW(L"UniformResourceLocatorW");
    return kind;
}
static void bring_wide(const wchar_t *w) {
    char *s = narrow(w);
    if (*s) bring(s);
    free(s);
}

static HRESULT STDMETHODCALLTYPE ask(IDropTarget *me, REFIID what, void **out) {
    if (!IsEqualIID(what, &IID_IUnknown) && !IsEqualIID(what, &IID_IDropTarget)) { *out = NULL; return E_NOINTERFACE; }
    *out = me;
    return S_OK;
}
// There is one for as long as the app lives.
static ULONG STDMETHODCALLTYPE count(IDropTarget *me) { (void)me; return 1; }
static HRESULT STDMETHODCALLTYPE enters(IDropTarget *me, IDataObject *data, DWORD keys, POINTL at, DWORD *does) {
    (void)me; (void)keys; (void)at;
    g_good = g_over = offers(data, CF_HDROP) || offers(data, address());
    *does = g_good ? *does & (DROPEFFECT_COPY | DROPEFFECT_LINK) : DROPEFFECT_NONE;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE moves(IDropTarget *me, DWORD keys, POINTL at, DWORD *does) {
    (void)me; (void)keys; (void)at;
    *does = !g_good ? DROPEFFECT_NONE : *does & DROPEFFECT_COPY ? DROPEFFECT_COPY : *does & DROPEFFECT_LINK;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE leaves(IDropTarget *me) { (void)me; g_over = false; return S_OK; }
static HRESULT STDMETHODCALLTYPE drops(IDropTarget *me, IDataObject *data, DWORD keys, POINTL at, DWORD *does) {
    bool files = offers(data, CF_HDROP);
    FORMATETC f = {files ? CF_HDROP : address(), NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM got = {0};
    g_over = false;
    if (g_good && SUCCEEDED(IDataObject_GetData(data, &f, &got))) {
        if (files) {
            HDROP all = (HDROP)got.hGlobal;
            UINT n = DragQueryFileW(all, 0xffffffff, NULL, 0);
            for (UINT i = 0; i < n; i++) {
                UINT room = DragQueryFileW(all, i, NULL, 0) + 1;
                wchar_t *w = calloc(room, sizeof *w);
                if (w && DragQueryFileW(all, i, w, room)) bring_wide(w);
                free(w);
            }
        } else {
            const wchar_t *w = GlobalLock(got.hGlobal);
            if (w) bring_wide(w);
            GlobalUnlock(got.hGlobal);
        }
        ReleaseStgMedium(&got);
    }
    return moves(me, keys, at, does);
}
static IDropTargetVtbl g_drop_table = {ask, count, count, enters, moves, leaves, drops};
static IDropTarget g_drop = {&g_drop_table};

int32_t klisha_dragged(void) { return g_over; }

// A browser starts the app anew for each link. When one is open already that one gets the link, through a window nobody sees.
#define LINKS L"KlishaLinks"
enum { LINK = 0x6b6c };  // what the message is, for other programs may send some too

static LRESULT CALLBACK hears(HWND w, UINT what, WPARAM from, LPARAM with) {
    const COPYDATASTRUCT *d = (const void *)with;
    if (what != WM_COPYDATA) return DefWindowProcW(w, what, from, with);
    if (!d || d->dwData != LINK || !d->lpData || !d->cbData || d->cbData > 4096) return FALSE;
    char *link = text(d->lpData, d->cbData);
    bool good = (!strncmp(link, "https://", 8) || !strncmp(link, "http://", 7)) && !strpbrk(link, " \r\n");
    if (good) {
        bring(link);
        if (IsIconic(g_win)) ShowWindow(g_win, SW_RESTORE);
        SetForegroundWindow(g_win);
    }
    free(link);
    return good;
}
static void listen(void) {
    WNDCLASSW c = {.lpfnWndProc = hears, .hInstance = GetModuleHandleW(NULL), .lpszClassName = LINKS};
    if (RegisterClassW(&c)) CreateWindowExW(0, LINKS, NULL, 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, c.hInstance, NULL);
}

int32_t klisha_pass(const uint8_t *link, uint64_t n) {
    HWND to = FindWindowExW(HWND_MESSAGE, NULL, LINKS, NULL);
    DWORD who = 0;
    DWORD_PTR took = 0;
    if (!to || n > 4096) return 0;
    GetWindowThreadProcessId(to, &who);
    AllowSetForegroundWindow(who);
    COPYDATASTRUCT d = {LINK, (DWORD)n, (void *)link};
    return SendMessageTimeoutW(to, WM_COPYDATA, 0, (LPARAM)&d, SMTO_ABORTIFHUNG, 3000, &took) && took;
}

// The parts of the bar that are pressed and not dragged, four numbers for each: the tabs and the buttons.
void klisha_bar(const double *spots, uint64_t n) {
    float all[16];
    uint32_t some = (uint32_t)(n < 16 ? n : 16) / 4;
    for (uint32_t i = 0; i < some * 4; i++) all[i] = (float)spots[i];
    if (g_win) blood_win_set_titlebar(g_win, 32, 0, all, some);
}

void look(Hand *h) {
    static POINT last;
    static bool pressed;
    HWND w = window_handle();
    if (!w) { *h = (Hand){0}; return; }
    if (w != g_win) {
        g_win = w;
        if (SUCCEEDED(OleInitialize(NULL))) RegisterDragDrop(w, &g_drop);
        listen();
    }
    POINT at;
    // Not while Windows itself has the screen, as when it asks for a password.
    h->there = GetCursorPos(&at);
    if (!h->there) return;
    POINT in = at;
    ScreenToClient(w, &in);
    h->x = in.x / g_window.scale;
    h->y = in.y / g_window.scale;
    h->left = GetAsyncKeyState(GetSystemMetrics(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON) & 0x8000;
    HWND under = WindowFromPoint(at);
    h->inside = under && GetAncestor(under, GA_ROOT) == w && h->x >= 0 && h->y >= 0 && h->x < g_window.wide && h->y < g_window.tall;
    if (at.x != last.x || at.y != last.y || pressed != h->left) h->moved = now();
    last = at;
    pressed = h->left;
    MONITORINFO m = {.cbSize = sizeof m};
    RECT r;
    h->whole = !(GetWindowLongPtrW(w, GWL_STYLE) & WS_THICKFRAME) && GetWindowRect(w, &r) && GetMonitorInfoW(MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST), &m) && EqualRect(&r, &m.rcMonitor);
    bool front = GetForegroundWindow() == w;
    if (front && !h->front) h->moved = now();
    h->front = front;
}

bool space_down(void) { return GetAsyncKeyState(VK_SPACE) & 0x8000; }
void hide_pointer(bool on) { ShowCursor(!on); }
void keep_awake(bool on) { SetThreadExecutionState(ES_CONTINUOUS | (on ? ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED : 0)); }

// The window goes with the pointer that holds a tab, as if it held the bar.
void klisha_carry(void) {
    POINT at;
    if (!g_win || !GetCursorPos(&at)) return;
    ReleaseCapture();
    // Not at once: Windows keeps the thread until the button is let go of, and that has to be while Blood waits for it.
    PostMessageW(g_win, WM_NCLBUTTONDOWN, HTCAPTION, MAKELPARAM(at.x, at.y));
}

static void choose(void *busy) {
    IFileOpenDialog *d = NULL;
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    if (SUCCEEDED(CoCreateInstance(&CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER, &IID_IFileOpenDialog, (void **)&d))) {
        COMDLG_FILTERSPEC kinds[] = {{L"Videos", L"*.mp4;*.m4v;*.mov;*.mkv;*.webm;*.avi;*.flv;*.ogv;*.mpg;*.mpeg;*.ts;*.wmv;*.3gp"}, {L"All files", L"*.*"}};
        IShellItem *item = NULL;
        wchar_t *path = NULL;
        IFileOpenDialog_SetFileTypes(d, 2, kinds);
        if (SUCCEEDED(IFileOpenDialog_Show(d, g_win)) && SUCCEEDED(IFileOpenDialog_GetResult(d, &item)) && SUCCEEDED(IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &path))) bring_wide(path);
        CoTaskMemFree(path);
        if (item) IShellItem_Release(item);
        IFileOpenDialog_Release(d);
    }
    if (SUCCEEDED(com)) CoUninitialize();
    InterlockedExchange(busy, 0);
}

// Asks for a film on the disk, on a thread of its own so that the app goes on. The film comes as if it was dropped.
int64_t klisha_choose(uint8_t *out, uint64_t room) {
    static LONG busy;
    (void)out; (void)room;
    if (InterlockedExchange(&busy, 1)) return 0;
    if (!thread(choose, &busy)) busy = 0;
    return 0;
}

// Asks whether to end the app while something is being exported.
int32_t klisha_sure(void) { return MessageBoxW(g_win, L"Stop the export and quit?", L"Klisha", MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2) == IDOK; }

static void show_file(void *with) {
    char *file = with;
    bool there = file_there(file);
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    wchar_t *w = wide(file), *last = wcsrchr(w, '\\');
    if (!there && last) *last = 0;
    PIDLIST_ABSOLUTE item = there ? ILCreateFromPathW(w) : NULL;
    if (item) { SHOpenFolderAndSelectItems(item, 0, NULL, 0); ILFree(item); } else ShellExecuteW(NULL, L"open", w, NULL, NULL, SW_SHOWNORMAL);
    free(w);
    free(file);
    if (SUCCEEDED(com)) CoUninitialize();
}

// Shows a file in the Explorer, or the folder it was in when it is not there any more.
void klisha_reveal(const uint8_t *p, uint64_t n) {
    char *file = text(p, n);
    if (!thread(show_file, file)) free(file);
}

// Blood hears of the middle button by itself.
int32_t klisha_middle(double *out, uint64_t room) { (void)out; (void)room; return 0; }
