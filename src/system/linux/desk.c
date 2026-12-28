// The window on Linux. Blood opens it, and what Blood does not tell of is asked of the X server, over a connection of our own:
// where the pointer is, whether the space bar is still down, and what is dropped. Without an X server none of it is known.
#include "../desk/stage.h"
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <xcb/xcb.h>

static xcb_connection_t *g_x;
static xcb_window_t g_root, g_win, g_mouth;  // the last takes what is dropped
static double g_reset;
static bool g_awake;

typedef enum { PID, STATE, FULL, ACTIVE, AWARE, PROXY, ENTER, POSITION, STATUS, LEAVE, DROP, FINISHED, SELECTION, COPY, URIS, TYPES, ATOMS } Name;
static const char *const NAMES[ATOMS] = {
    "_NET_WM_PID", "_NET_WM_STATE", "_NET_WM_STATE_FULLSCREEN", "_NET_ACTIVE_WINDOW", "XdndAware", "XdndProxy", "XdndEnter", "XdndPosition",
    "XdndStatus", "XdndLeave", "XdndDrop", "XdndFinished", "XdndSelection", "XdndActionCopy", "text/uri-list", "XdndTypeList",
};
static xcb_atom_t g_atoms[ATOMS];

// Blood takes Wayland when it can. There a window learns nothing of the pointer beside it, and has no frame of its own in every
// desktop, so X11 goes first where both are. `KLISHA_WAYLAND=1` leaves it at Wayland.
__attribute__((constructor)) static void prefer_x11(void) {
    const char *x = getenv("DISPLAY"), *stay = getenv("KLISHA_WAYLAND");
    if (x && *x && !(stay && *stay)) unsetenv("WAYLAND_DISPLAY");
}

static bool connect_x(void) {
    static bool tried;
    if (tried) return g_x;
    tried = true;
    if (getenv("WAYLAND_DISPLAY")) return false;
    int nth = 0;
    g_x = xcb_connect(NULL, &nth);
    if (xcb_connection_has_error(g_x)) { xcb_disconnect(g_x); g_x = NULL; return false; }
    xcb_screen_iterator_t all = xcb_setup_roots_iterator(xcb_get_setup(g_x));
    for (; nth > 0 && all.rem > 1; nth--) xcb_screen_next(&all);
    g_root = all.data->root;
    xcb_intern_atom_cookie_t asked[ATOMS];
    for (int i = 0; i < ATOMS; i++) asked[i] = xcb_intern_atom(g_x, 0, (uint16_t)strlen(NAMES[i]), NAMES[i]);
    for (int i = 0; i < ATOMS; i++) {
        xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(g_x, asked[i], NULL);
        g_atoms[i] = r ? r->atom : XCB_ATOM_NONE;
        free(r);
    }
    return true;
}

static xcb_get_property_reply_t *property(xcb_window_t w, xcb_atom_t name, uint32_t words) {
    return xcb_get_property_reply(g_x, xcb_get_property(g_x, 0, w, name, XCB_GET_PROPERTY_TYPE_ANY, 0, words), NULL);
}
static uint32_t number(xcb_window_t w, xcb_atom_t name) {
    xcb_get_property_reply_t *r = property(w, name, 1);
    uint32_t x = r && r->format == 32 && r->value_len ? *(uint32_t *)xcb_get_property_value(r) : 0;
    free(r);
    return x;
}

// Our own window that shows, somewhere below `w`: window managers put them into frames.
static xcb_window_t find(xcb_window_t w, uint32_t pid, int deep) {
    xcb_query_tree_reply_t *tree = xcb_query_tree_reply(g_x, xcb_query_tree(g_x, w), NULL);
    if (!tree) return 0;
    xcb_window_t *all = xcb_query_tree_children(tree), found = 0;
    for (int i = xcb_query_tree_children_length(tree) - 1; i >= 0 && !found; i--) {
        if (number(all[i], g_atoms[PID]) == pid) {
            xcb_get_window_attributes_reply_t *a = xcb_get_window_attributes_reply(g_x, xcb_get_window_attributes(g_x, all[i]), NULL);
            if (a && a->map_state == XCB_MAP_STATE_VIEWABLE && !a->override_redirect) found = all[i];
            free(a);
        }
        if (!found && deep > 0) found = find(all[i], pid, deep - 1);
    }
    free(tree);
    return found;
}

// What is dropped on the window is told to one of ours, for Blood does not listen.
static void take_drops(void) {
    g_mouth = xcb_generate_id(g_x);
    xcb_create_window(g_x, XCB_COPY_FROM_PARENT, g_mouth, g_root, -10, -10, 1, 1, 0, XCB_WINDOW_CLASS_INPUT_ONLY, XCB_COPY_FROM_PARENT, 0, NULL);
    uint32_t version = 5;
    xcb_window_t both[] = {g_win, g_mouth};
    for (int i = 0; i < 2; i++) {
        xcb_change_property(g_x, XCB_PROP_MODE_REPLACE, both[i], g_atoms[AWARE], XCB_ATOM_ATOM, 32, 1, &version);
        xcb_change_property(g_x, XCB_PROP_MODE_REPLACE, both[i], g_atoms[PROXY], XCB_ATOM_WINDOW, 32, 1, &g_mouth);
    }
}

static struct { xcb_window_t from; bool good, over; } g_drag;

static void answer(Name what, uint32_t a, uint32_t b) {
    xcb_client_message_event_t e = {.response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = g_drag.from, .type = g_atoms[what]};
    e.data.data32[0] = g_win;
    e.data.data32[1] = a;
    if (what == STATUS) e.data.data32[4] = b; else e.data.data32[2] = b;
    xcb_send_event(g_x, 0, g_drag.from, XCB_EVENT_MASK_NO_EVENT, (const char *)&e);
}

// Whether what is dragged has addresses in it.
static bool has_uris(const xcb_client_message_event_t *e) {
    if (!(e->data.data32[1] & 1)) {
        for (int i = 2; i < 5; i++) if (e->data.data32[i] == g_atoms[URIS]) return true;
        return false;
    }
    xcb_get_property_reply_t *r = property(g_drag.from, g_atoms[TYPES], 256);
    bool found = false;
    for (uint32_t i = 0; r && r->format == 32 && i < r->value_len; i++) found |= ((xcb_atom_t *)xcb_get_property_value(r))[i] == g_atoms[URIS];
    free(r);
    return found;
}

static int hex(char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; }

// A line for each: files, whose names are written as on the web, and links.
static void bring_uris(const char *p, size_t n) {
    char *all = text((const uint8_t *)p, n), *rest = all;
    for (char *line; (line = strtok_r(rest, "\r\n", &rest));) {
        if (*line == '#') continue;
        if (strncmp(line, "file://", 7)) { bring(line); continue; }
        char *from = strchr(line + 7, '/'), *to = line;
        for (; from && *from; from++) {
            if (*from == '%' && hex(from[1]) >= 0 && hex(from[2]) >= 0) { *to++ = (char)(hex(from[1]) << 4 | hex(from[2])); from += 2; } else *to++ = *from;
        }
        *to = 0;
        if (*line == '/' && !strchr(line, '\n')) bring(line);
    }
    free(all);
}

static void hear(void) {
    for (xcb_generic_event_t *e; (e = xcb_poll_for_event(g_x)); free(e)) {
        int kind = e->response_type & 0x7f;
        if (kind == XCB_SELECTION_NOTIFY) {
            xcb_get_property_reply_t *r = property(g_mouth, g_atoms[URIS], 1 << 16);
            if (r && r->format == 8) bring_uris(xcb_get_property_value(r), (size_t)xcb_get_property_value_length(r));
            answer(FINISHED, r && r->format == 8, g_atoms[COPY]);
            free(r);
            g_drag.over = false;
        }
        if (kind != XCB_CLIENT_MESSAGE) continue;
        xcb_client_message_event_t *m = (void *)e;
        if (m->type == g_atoms[ENTER]) { g_drag.from = m->data.data32[0]; g_drag.good = g_drag.over = has_uris(m); }
        else if (m->type == g_atoms[POSITION]) answer(STATUS, g_drag.good, g_drag.good ? g_atoms[COPY] : XCB_ATOM_NONE);
        else if (m->type == g_atoms[LEAVE]) g_drag.over = false;
        else if (m->type == g_atoms[DROP]) {
            if (g_drag.good) xcb_convert_selection(g_x, g_mouth, g_atoms[SELECTION], g_atoms[URIS], g_atoms[URIS], m->data.data32[2]); else answer(FINISHED, 0, XCB_ATOM_NONE);
            g_drag.over = false;
        }
    }
}

int32_t klisha_dragged(void) { return g_drag.over; }

static bool is_whole(void) {
    xcb_get_property_reply_t *r = property(g_win, g_atoms[STATE], 32);
    bool whole = false;
    for (uint32_t i = 0; r && r->format == 32 && i < r->value_len; i++) whole |= ((xcb_atom_t *)xcb_get_property_value(r))[i] == g_atoms[FULL];
    free(r);
    return whole;
}

void look(Hand *h) {
    static int px, py;
    static uint16_t buttons;
    if (!connect_x() || xcb_connection_has_error(g_x)) { *h = (Hand){0}; return; }
    if (!g_win) {
        g_win = find(g_root, (uint32_t)getpid(), 3);
        if (!g_win) return;
        take_drops();
    }
    hear();
    xcb_query_pointer_reply_t *p = xcb_query_pointer_reply(g_x, xcb_query_pointer(g_x, g_win), NULL);
    if (!p) { g_win = 0; *h = (Hand){0}; return; }
    // The pointer is in the window itself only when no other lies there.
    h->there = p->same_screen;
    h->x = p->win_x / g_window.scale;
    h->y = p->win_y / g_window.scale;
    h->left = p->mask & XCB_BUTTON_MASK_1;
    h->inside = h->x >= 0 && h->y >= 0 && h->x < g_window.wide && h->y < g_window.tall;
    if (h->inside) {
        // Down from the root: the first window under the pointer has to lead to ours.
        xcb_window_t at = g_root;
        for (int i = 0; i < 5 && at && at != g_win; i++) {
            xcb_query_pointer_reply_t *q = xcb_query_pointer_reply(g_x, xcb_query_pointer(g_x, at), NULL);
            at = q ? q->child : 0;
            free(q);
        }
        h->inside = at == g_win;
    }
    if (px != p->root_x || py != p->root_y || buttons != p->mask) h->moved = now();
    px = p->root_x; py = p->root_y; buttons = p->mask;
    free(p);
    h->whole = is_whole();
    bool front = number(g_root, g_atoms[ACTIVE]) == g_win;
    if (front && !h->front) h->moved = now();
    h->front = front;
    if (g_awake && now() - g_reset > 30) { g_reset = now(); xcb_force_screen_saver(g_x, XCB_SCREEN_SAVER_RESET); }
    xcb_flush(g_x);
}

bool space_down(void) {
    if (!g_x) return false;
    xcb_query_keymap_reply_t *r = xcb_query_keymap_reply(g_x, xcb_query_keymap(g_x), NULL);
    bool down = r && r->keys[65 / 8] >> 65 % 8 & 1;  // the space bar has the same number on every keyboard
    free(r);
    return down;
}

void hide_pointer(bool on) {
    if (!g_x || !g_win) return;
    static xcb_cursor_t none;
    if (!none) {
        xcb_pixmap_t dot = xcb_generate_id(g_x);
        xcb_create_pixmap(g_x, 1, dot, g_root, 1, 1);
        xcb_gcontext_t gc = xcb_generate_id(g_x);
        xcb_create_gc(g_x, gc, dot, XCB_GC_FOREGROUND, &(uint32_t){0});
        xcb_poly_fill_rectangle(g_x, dot, gc, 1, &(xcb_rectangle_t){0, 0, 1, 1});
        none = xcb_generate_id(g_x);
        xcb_create_cursor(g_x, none, dot, dot, 0, 0, 0, 0, 0, 0, 0, 0);
        xcb_free_gc(g_x, gc);
        xcb_free_pixmap(g_x, dot);
    }
    xcb_change_window_attributes(g_x, g_win, XCB_CW_CURSOR, &(uint32_t){on ? none : XCB_CURSOR_NONE});
    xcb_flush(g_x);
}

void keep_awake(bool on) { g_awake = on; }

// Dialogs come from the desktop's own programs, which run beside the app so that it goes on meanwhile.
static bool has(const char *program) { return run((const char *[]){"/bin/sh", "-c", "command -v \"$1\"", "sh", program, NULL}, NULL, 0); }

// Inside Windows there is a better one than those.
static bool in_windows(void) { return file_there("/proc/sys/fs/binfmt_misc/WSLInterop") || file_there("/proc/sys/fs/binfmt_misc/WSLInterop-late"); }

#define KINDS "*.mp4 *.m4v *.mov *.mkv *.webm *.avi *.flv *.ogv *.mpg *.mpeg *.ts *.wmv *.3gp"

static void choose(void *busy) {
    Bytes said = {0};
    if (has("zenity")) run((const char *[]){"zenity", "--file-selection", "--title=Open file", "--file-filter=Videos | " KINDS, "--file-filter=All files | *", NULL}, &said, 8192);
    else if (has("kdialog")) run((const char *[]){"kdialog", "--getopenfilename", ".", KINDS, NULL}, &said, 8192);
    else if (in_windows()) {
        const char *script = "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d = New-Object System.Windows.Forms.OpenFileDialog; "
                             "$d.Filter = 'Videos|*.mp4;*.m4v;*.mov;*.mkv;*.webm;*.avi;*.flv;*.ogv;*.mpg;*.mpeg;*.ts;*.wmv;*.3gp|All files|*.*'; if ($d.ShowDialog() -eq 'OK') { $d.FileName }";
        Bytes there = {0};
        if (run((const char *[]){"powershell.exe", "-NoProfile", "-STA", "-Command", script, NULL}, &there, 8192) && there.n) {
            there.p[strcspn((char *)there.p, "\r\n")] = 0;
            run((const char *[]){"wslpath", "-u", (char *)there.p, NULL}, &said, 8192);
        }
        drop(&there);
    }
    if (said.n) said.p[strcspn((char *)said.p, "\r\n")] = 0;
    if (said.n && said.p[0] == '/') bring((char *)said.p);
    drop(&said);
    __atomic_store_n((bool *)busy, false, __ATOMIC_RELEASE);
}

// Asks for a film on the disk. It comes as if it was dropped.
int64_t klisha_choose(uint8_t *out, uint64_t room) {
    static bool busy;
    (void)out; (void)room;
    if (__atomic_exchange_n(&busy, true, __ATOMIC_ACQ_REL)) return 0;
    if (!thread(choose, &busy)) busy = false;
    return 0;
}

// Asks whether to end the app while something is being exported. Where nothing can ask, it ends.
int32_t klisha_sure(void) {
    if (has("zenity")) return run((const char *[]){"zenity", "--question", "--title=Klisha", "--text=Stop the export and quit?", "--ok-label=Quit", "--cancel-label=Cancel", NULL}, NULL, 0);
    if (has("kdialog")) return run((const char *[]){"kdialog", "--warningcontinuecancel", "Stop the export and quit?", "--continue-label", "Quit", NULL}, NULL, 0);
    return 1;
}

static void show_file(void *with) {
    char *file = with, *folder = text((uint8_t *)file, strlen(file)), *last = strrchr(folder, '/');
    if (last && last != folder) *last = 0;
    bool done = false;
    if (in_windows()) {
        Bytes there = {0};
        if (run((const char *[]){"wslpath", "-w", file_there(file) ? file : folder, NULL}, &there, 8192) && there.n) {
            there.p[strcspn((char *)there.p, "\r\n")] = 0;
            char *what = malloc(there.n + 16);
            if (what) {
                sprintf(what, "%s%s", file_there(file) ? "/select," : "", (char *)there.p);
                run((const char *[]){"explorer.exe", what, NULL}, NULL, 0);  // it never says that it went well
                done = true;
            }
            free(what);
        }
        drop(&there);
    }
    if (!done && file_there(file)) {
        // The name as an address, with everything that could mean something else written as a number.
        Bytes uri = {0};
        add(&uri, "array:string:file://", 20);
        for (const char *c = file; *c; c++) {
            char one[4];
            bool plain = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || strchr("/-_.~", *c);
            add(&uri, one, (size_t)snprintf(one, sizeof one, plain ? "%c" : "%%%02X", (unsigned char)*c));
        }
        done = run((const char *[]){"dbus-send", "--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems", (char *)uri.p, "string:", NULL}, NULL, 0);
        drop(&uri);
    }
    if (!done) run((const char *[]){"xdg-open", folder, NULL}, NULL, 0);
    free(folder);
    free(file);
}

// Shows a file in the file manager, or the folder it was in when it is not there any more.
void klisha_reveal(const uint8_t *p, uint64_t n) {
    char *file = text(p, n);
    if (!thread(show_file, file)) free(file);
}

// The window manager's bar moves the window here, so nothing else has to.
void klisha_carry(void) {}

// Blood draws the film here, and nothing lies under it. It also hears of the middle button by itself.
void stage(const Scene *s) { (void)s; }
int32_t klisha_dim(void) { return 0; }
void klisha_coats(const double *list, uint64_t n, double beat) { (void)list; (void)n; (void)beat; }
int32_t klisha_middle(double *out, uint64_t room) { (void)out; (void)room; return 0; }
int32_t klisha_pass(const uint8_t *link, uint64_t n) { (void)link; (void)n; return 0; }
