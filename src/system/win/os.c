// What Windows does for the app: threads, programs, files, and libmpv.
#include "os.h"
#include <process.h>
#include <shlobj.h>
#include <stdlib.h>
#include <string.h>

void lock_make(Lock *l) { InitializeSRWLock(l); }
void lock(Lock *l) { AcquireSRWLockExclusive(l); }
void unlock(Lock *l) { ReleaseSRWLockExclusive(l); }
void bell_make(Bell *b) { InitializeConditionVariable(b); }
void bell_wait(Bell *b, Lock *l) { SleepConditionVariableSRW(b, l, INFINITE, 0); }
void bell_ring(Bell *b) { WakeAllConditionVariable(b); }

typedef struct { void (*does)(void *); void *with; } Task;
static unsigned __stdcall begin(void *p) {
    Task t = *(Task *)p;
    free(p);
    t.does(t.with);
    return 0;
}
bool thread(void (*does)(void *), void *with) {
    Task *t = malloc(sizeof *t);
    if (!t) return false;
    *t = (Task){does, with};
    HANDLE h = (HANDLE)_beginthreadex(NULL, 0, begin, t, 0, NULL);
    if (!h) { free(t); return false; }
    CloseHandle(h);
    return true;
}

double now(void) {
    static LARGE_INTEGER each;
    LARGE_INTEGER t;
    if (!each.QuadPart) QueryPerformanceFrequency(&each);
    QueryPerformanceCounter(&t);
    return (double)t.QuadPart / (double)each.QuadPart;
}
// Windows counts tenths of a microsecond from the year 1601.
static double unix_time(FILETIME t) { return (double)((uint64_t)t.dwHighDateTime << 32 | t.dwLowDateTime) / 1e7 - 11644473600.0; }
double wall(void) {
    FILETIME t;
    GetSystemTimePreciseAsFileTime(&t);
    return unix_time(t);
}

wchar_t *wide(const char *s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    wchar_t *w = calloc((size_t)(n > 0 ? n : 1), sizeof *w);
    if (!w) abort();
    if (n > 0) MultiByteToWideChar(CP_UTF8, 0, s, -1, w, n);
    return w;
}
char *narrow(const wchar_t *w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
    char *s = calloc((size_t)(n > 0 ? n : 1), 1);
    if (!s) abort();
    if (n > 0) WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
    return s;
}

// It is a part of the app and lies beside it: no package has the library alone.
void *mpv_library(char *why, size_t room) {
    HMODULE library = LoadLibraryExW(L"libmpv-2.dll", NULL, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
    if (!library) snprintf(why, room, "libmpv-2.dll could not be loaded (error %lu). It belongs beside klisha.exe", GetLastError());
    return library;
}
void *mpv_function(void *library, const char *name) { return (void *)GetProcAddress(library, name); }

// Programs get one line, which they take apart again: a backslash means itself unless a quote comes after it.
static void add_arg(Bytes *line, const char *arg) {
    if (line->n) add(line, " ", 1);
    add(line, "\"", 1);
    for (const char *c = arg;; c++) {
        size_t n = strspn(c, "\\");
        c += n;
        for (size_t i = 0; i < (*c && *c != '"' ? n : 2 * n); i++) add(line, "\\", 1);
        if (!*c) break;
        if (*c == '"') add(line, "\\", 1);
        add(line, c, 1);
    }
    add(line, "\"", 1);
}

// The Path that Windows keeps for one of its two sides, or nothing.
static wchar_t *kept_path(HKEY side, const wchar_t *key) {
    DWORD size = 0;
    if (RegGetValueW(side, key, L"Path", RRF_RT_REG_SZ, NULL, NULL, &size)) return NULL;
    wchar_t *w = calloc(1, size + sizeof *w);
    if (w && RegGetValueW(side, key, L"Path", RRF_RT_REG_SZ, NULL, w, &size)) { free(w); w = NULL; }
    return w;
}

// yt-dlp, ffmpeg and deno come from winget, Scoop or Chocolatey, which put them on the Path. The app has that as it was when it
// began, so what was installed since is added to it.
void find_programs(void) {
    static Lock one = LOCK_INIT;
    static wchar_t *first;
    lock(&one);
    if (!first) {
        DWORD n = GetEnvironmentVariableW(L"PATH", NULL, 0);
        first = calloc((size_t)n + 1, sizeof *first);
        if (first && n) GetEnvironmentVariableW(L"PATH", first, n);
    }
    wchar_t *mine = kept_path(HKEY_CURRENT_USER, L"Environment"), *all = kept_path(HKEY_LOCAL_MACHINE, L"SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
    size_t room = (first ? wcslen(first) : 0) + (all ? wcslen(all) : 0) + (mine ? wcslen(mine) : 0) + 3;
    wchar_t *path = calloc(room, sizeof *path);
    if (path && first) {
        _snwprintf(path, room, L"%ls;%ls;%ls", first, all ? all : L"", mine ? mine : L"");
        SetEnvironmentVariableW(L"PATH", path);
    }
    free(path);
    free(all);
    free(mine);
    unlock(&one);
}

// Where yt-dlp runs. It tries some films by writing a little of them where it is, and an app that a browser opened is in System32,
// where nobody may write. The others stay, for a film may be named from where the app is.
static const wchar_t *place_for(const char *program, wchar_t *room, DWORD n) {
    if (strcmp(program, "yt-dlp")) return NULL;
    DWORD had = ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\Klisha", room, n);
    DWORD kind = had && had <= n ? GetFileAttributesW(room) : INVALID_FILE_ATTRIBUTES;
    return kind != INVALID_FILE_ATTRIBUTES && (kind & FILE_ATTRIBUTE_DIRECTORY) ? room : NULL;
}

bool start_program(const char *const *args, HANDLE in, HANDLE out, HANDLE err, HANDLE job, HANDLE *process, DWORD *pid) {
    Bytes line = {0};
    for (const char *const *a = args; *a; a++) add_arg(&line, *a);
    wchar_t *all = wide((char *)line.p);
    drop(&line);
    SECURITY_ATTRIBUTES shared = {sizeof shared, NULL, TRUE};
    HANDLE none = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &shared, OPEN_EXISTING, 0, NULL);
    if (!in) in = none;
    if (!out) out = none;
    if (!err) err = none;
    // Else each program would keep open what another one started at the same moment writes to.
    HANDLE all_given[] = {none, in, out, err}, given[4];
    size_t room = 0;
    int n = 0;
    // None of them twice, which Windows refuses.
    for (int i = 0; i < 4; i++) { bool had = false; for (int k = 0; k < n; k++) had = had || given[k] == all_given[i]; if (!had) given[n++] = all_given[i]; }
    InitializeProcThreadAttributeList(NULL, 1, 0, &room);
    STARTUPINFOEXW how = {.StartupInfo = {.cb = sizeof how, .dwFlags = STARTF_USESTDHANDLES, .hStdInput = in, .hStdOutput = out, .hStdError = err}, .lpAttributeList = malloc(room)};
    PROCESS_INFORMATION made = {0};
    wchar_t place[1024];
    bool good = false;
    DWORD bad = 0;
    if (how.lpAttributeList && InitializeProcThreadAttributeList(how.lpAttributeList, 1, 0, &room)) {
        UpdateProcThreadAttribute(how.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, given, (size_t)n * sizeof *given, NULL, NULL);
        good = CreateProcessW(NULL, all, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, NULL, place_for(args[0], place, 1024), &how.StartupInfo, &made);
        bad = GetLastError();
        DeleteProcThreadAttributeList(how.lpAttributeList);
    }
    free(how.lpAttributeList);
    free(all);
    CloseHandle(none);
    if (!good) { SetLastError(bad); return false; }
    if (job) AssignProcessToJobObject(job, made.hProcess);
    ResumeThread(made.hThread);
    CloseHandle(made.hThread);
    *process = made.hProcess;
    if (pid) *pid = made.dwProcessId;
    return true;
}

bool run(const char *const *args, Bytes *out, size_t most) {
    SECURITY_ATTRIBUTES shared = {sizeof shared, NULL, TRUE};
    HANDLE from, to, process;
    if (!CreatePipe(&from, &to, &shared, 1 << 16)) return false;
    SetHandleInformation(from, HANDLE_FLAG_INHERIT, 0);
    bool good = start_program(args, NULL, to, NULL, NULL, &process, NULL);
    CloseHandle(to);
    if (!good) { CloseHandle(from); return false; }
    char *some = malloc(1 << 16);
    for (DWORD n; some && ReadFile(from, some, 1 << 16, &n, NULL);) if (out && (out->n + n > most || !add(out, some, n))) { good = false; break; }
    free(some);
    // One that still writes ends when nobody reads.
    CloseHandle(from);
    WaitForSingleObject(process, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(process, &code);
    CloseHandle(process);
    return good && code == 0;
}

FILE *open_file(const char *path, const char *how) {
    wchar_t *w = wide(path), *h = wide(how);
    FILE *f = _wfopen(w, h);
    free(w);
    free(h);
    return f;
}
static bool facts(const char *path, WIN32_FILE_ATTRIBUTE_DATA *out) {
    wchar_t *w = wide(path);
    bool there = GetFileAttributesExW(w, GetFileExInfoStandard, out);
    free(w);
    return there;
}
bool file_there(const char *path) {
    WIN32_FILE_ATTRIBUTE_DATA d;
    return facts(path, &d);
}
double file_age(const char *path) {
    WIN32_FILE_ATTRIBUTE_DATA d;
    return facts(path, &d) ? wall() - unix_time(d.ftLastWriteTime) : -1;
}
bool make_folder(const char *path) {
    wchar_t *w = wide(path);
    for (wchar_t *c = w; *c; c++) if (*c == '/') *c = '\\';
    int bad = SHCreateDirectoryExW(NULL, w, NULL);
    free(w);
    return bad == ERROR_SUCCESS || bad == ERROR_ALREADY_EXISTS || bad == ERROR_FILE_EXISTS;
}

static bool known_folder(const KNOWNFOLDERID *which, const char *in, char *out, size_t room) {
    wchar_t *w = NULL;
    bool good = SUCCEEDED(SHGetKnownFolderPath(which, KF_FLAG_CREATE, NULL, &w));
    char *s = good ? narrow(w) : NULL;
    if (s) good = snprintf(out, room, "%s%s", s, in) < (int)room;
    free(s);
    CoTaskMemFree(w);
    return good;
}
bool cache_folder(char *out, size_t room) { return known_folder(&FOLDERID_LocalAppData, "\\Klisha", out, room); }
bool downloads_folder(char *out, size_t room) { return known_folder(&FOLDERID_Downloads, "", out, room); }
