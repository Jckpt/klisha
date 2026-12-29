// yt-dlp and ffmpeg in the background. Each writes to `out` and `err` in its folder, and when it has ended its result is in `code`.
#include "os.h"
#include <psapi.h>
#include <stdlib.h>
#include <string.h>

enum { ARGS = 256, JOBS = 64 };
typedef struct { int64_t id; char *dir, *args; double at; HANDLE job, stop, done; } Job;
static Job *g_jobs[JOBS];
static Lock g_lock = LOCK_INIT;

static void path_in(const char *dir, const char *name, char *out, size_t room) { snprintf(out, room, "%s\\%s", dir, name); }

static HANDLE new_file(const char *dir, const char *name) {
    char path[2048];
    path_in(dir, name, path, sizeof path);
    wchar_t *w = wide(path);
    SECURITY_ATTRIBUTES shared = {sizeof shared, NULL, TRUE};
    HANDLE h = CreateFileW(w, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &shared, CREATE_ALWAYS, 0, NULL);
    free(w);
    return h == INVALID_HANDLE_VALUE ? NULL : h;
}
static void remove_file(const char *dir, const char *name) {
    char path[2048];
    path_in(dir, name, path, sizeof path);
    wchar_t *w = wide(path);
    DeleteFileW(w);
    free(w);
}

// The number is there at once and whole, or not at all.
static void leave_code(const char *dir, unsigned long code) {
    char from[2048], to[2048];
    path_in(dir, "code.new", from, sizeof from);
    path_in(dir, "code", to, sizeof to);
    FILE *f = open_file(from, "wb");
    if (!f) return;
    fprintf(f, "%lu\n", code);
    fclose(f);
    wchar_t *a = wide(from), *b = wide(to);
    MoveFileExW(a, b, MOVEFILE_REPLACE_EXISTING);
    free(a);
    free(b);
}

// Whether a program, with whatever it starts, ends when the app does.
static void bind(HANDLE job, bool on) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {.BasicLimitInformation.LimitFlags = on ? JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE : 0};
    if (job) SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits);
}

// A yt-dlp that has begun already and waits for its link. It unpacks itself anew each time, which takes a second, and several
// when Windows holds up the programs that begin. It is not made to end: without the app nobody can write to it any more, so it
// ends by itself, and throws away what it unpacked.
static struct { char *dir, *args; size_t n; HANDLE job, process, in; bool begins; double at; } g_spare;

// How long the arguments are, each with a zero after it and one more at the end.
static size_t length(const char *args) { const char *a = args; while (*a) a += strlen(a) + 1; return (size_t)(a - args); }

static int split(const char *all, const char **args) {
    int n = 0;
    for (const char *a = all; *a && n < ARGS; a += strlen(a) + 1) args[n++] = a;
    args[n] = NULL;
    return n;
}

static void drop_spare(void) {
    if (g_spare.in) CloseHandle(g_spare.in);
    if (g_spare.process) CloseHandle(g_spare.process);
    if (g_spare.job) CloseHandle(g_spare.job);
    g_spare.in = g_spare.process = g_spare.job = NULL;
}

static void begin_spare(void *with) {
    (void)with;
    find_programs();
    const char *args[ARGS + 3];
    int n = split(g_spare.args, args);
    args[n++] = "-a"; args[n++] = "-"; args[n] = NULL;
    SECURITY_ATTRIBUTES shared = {sizeof shared, NULL, TRUE};
    HANDLE from = NULL, to = NULL, process = NULL, job = CreateJobObjectW(NULL, NULL);
    HANDLE out = make_folder(g_spare.dir) ? new_file(g_spare.dir, "out") : NULL, err = out ? new_file(g_spare.dir, "err") : NULL;
    bool good = job && err && CreatePipe(&from, &to, &shared, 0) && SetHandleInformation(to, HANDLE_FLAG_INHERIT, 0) && start_program(args, from, out, err, job, &process, NULL);
    if (from) CloseHandle(from);
    if (out) CloseHandle(out);
    if (err) CloseHandle(err);
    lock(&g_lock);
    g_spare.job = job;
    g_spare.in = to;
    g_spare.process = process;
    if (!good) drop_spare();
    g_spare.begins = false;
    unlock(&g_lock);
}

// Has a program wait for the link that `klisha_start` gets after the same arguments. Does nothing while there is one.
void klisha_warm(const uint8_t *dir, uint64_t dn, const uint8_t *args, uint64_t an) {
    lock(&g_lock);
    bool ended = g_spare.process && WaitForSingleObject(g_spare.process, 0) == WAIT_OBJECT_0;
    if (ended) drop_spare();
    // One that does not begin, or does not stay, is not tried again and again.
    bool begins = !g_spare.begins && !g_spare.process && now() >= g_spare.at;
    if (begins) {
        free(g_spare.dir);
        free(g_spare.args);
        g_spare.dir = text(dir, dn);
        for (char *c = g_spare.dir; *c; c++) if (*c == '/') *c = '\\';
        g_spare.args = text(args, an);
        g_spare.n = length(g_spare.args);
        g_spare.at = now() + 60;
        g_spare.begins = true;
    }
    unlock(&g_lock);
    if (begins && !thread(begin_spare, NULL)) { lock(&g_lock); g_spare.begins = false; unlock(&g_lock); }
}

static bool move_file(const char *from, const char *to, const char *name) {
    char a[2048], b[2048];
    path_in(from, name, a, sizeof a);
    path_in(to, name, b, sizeof b);
    wchar_t *x = wide(a), *y = wide(b);
    bool good = MoveFileExW(x, y, MOVEFILE_REPLACE_EXISTING);
    free(x);
    free(y);
    return good;
}

// Gives the link to the program that waits, if it was begun with the same arguments. Its files come along while it has them open.
static bool take_spare(Job *j, HANDLE *process) {
    bool good = false;
    lock(&g_lock);
    const char *rest = j->args + g_spare.n;
    if (g_spare.process && length(j->args) > g_spare.n + 3 && !memcmp(j->args, g_spare.args, g_spare.n) && !strcmp(rest, "--") && WaitForSingleObject(g_spare.process, 0) == WAIT_TIMEOUT) {
        const char *link = rest + 3;
        DWORD n = 0;
        good = !link[strlen(link) + 1] && !strpbrk(link, " \r\n") && move_file(g_spare.dir, j->dir, "out") && move_file(g_spare.dir, j->dir, "err")
            && WriteFile(g_spare.in, link, (DWORD)strlen(link), &n, NULL) && WriteFile(g_spare.in, "\n", 1, &n, NULL);
        if (good) {
            HANDLE mine = j->job;
            j->job = g_spare.job;
            g_spare.job = mine;
            bind(j->job, true);
            *process = g_spare.process;
            g_spare.process = NULL;
            g_spare.at = 0;
        }
        // It begins to read once nobody can write any more. One that could not be used ends.
        drop_spare();
    }
    unlock(&g_lock);
    return good;
}

// Whether yt-dlp has said all: one line. After that it only throws away what it unpacked, which can take seconds.
static bool said_all(const char *dir) {
    char path[2048], last = 0;
    path_in(dir, "out", path, sizeof path);
    FILE *f = open_file(path, "rb");
    if (!f) return false;
    if (!fseek(f, -1, SEEK_END) && fread(&last, 1, 1, f) != 1) last = 0;
    fclose(f);
    return last == '\n';
}

static void drop_job(Job *j) {
    CloseHandle(j->job);
    CloseHandle(j->stop);
    SetEvent(j->done);
    CloseHandle(j->done);
    free(j->dir);
    free(j->args);
    free(j);
}

static void work(void *with) {
    Job *j = with;
    bool stopped = false;
    for (double left; !stopped && (left = j->at - wall()) > 0;) stopped = WaitForSingleObject(j->stop, (DWORD)(left < 60 ? left * 1000 + 1 : 60000)) == WAIT_OBJECT_0;
    if (!stopped) {
        find_programs();
        const char *args[ARGS + 1];
        int n = split(j->args, args);
        HANDLE out = NULL, err = NULL, process = NULL;
        bool good = take_spare(j, &process), told = false;
        if (!good) {
            out = new_file(j->dir, "out");
            err = new_file(j->dir, "err");
            good = out && err && n && start_program(args, NULL, out, err, j->job, &process, NULL);
        }
        // As a shell says that there is no such program.
        unsigned long code = good ? 1 : GetLastError() == ERROR_FILE_NOT_FOUND ? 127 : 126;
        if (out) CloseHandle(out);
        if (err) CloseHandle(err);
        if (good) {
            HANDLE both[] = {process, j->stop};
            bool lines = !strcmp(args[0], "yt-dlp");
            DWORD how;
            while ((how = WaitForMultipleObjects(2, both, FALSE, lines && !told ? 30 : INFINITE)) == WAIT_TIMEOUT) if (said_all(j->dir)) { leave_code(j->dir, 0); bind(j->job, false); told = true; }
            stopped = how != WAIT_OBJECT_0;
            if (stopped) { TerminateJobObject(j->job, 1); WaitForSingleObject(process, 5000); }
            GetExitCodeProcess(process, &code);
            CloseHandle(process);
        }
        // The folder may belong to the next program by now.
        if (!stopped && !told) leave_code(j->dir, code);
    }
    lock(&g_lock);
    for (int i = 0; i < JOBS; i++) if (g_jobs[i] == j) g_jobs[i] = NULL;
    unlock(&g_lock);
    drop_job(j);
}

int64_t klisha_start(const uint8_t *dir, uint64_t dn, const uint8_t *args, uint64_t an, double at) {
    static int64_t last;
    Job *j = calloc(1, sizeof *j);
    if (!j) return 0;
    j->dir = text(dir, dn);
    for (char *c = j->dir; *c; c++) if (*c == '/') *c = '\\';
    j->args = text(args, an);
    j->at = at;
    j->id = ++last;
    j->job = CreateJobObjectW(NULL, NULL);
    bind(j->job, true);
    j->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
    j->done = CreateEventW(NULL, TRUE, FALSE, NULL);
    bool good = make_folder(j->dir);
    // What the last one left would be taken for this one's.
    remove_file(j->dir, "code");
    remove_file(j->dir, "progress");
    int64_t id = j->id;
    int place = -1;
    lock(&g_lock);
    for (int i = 0; i < JOBS && place < 0; i++) if (!g_jobs[i]) place = i;
    if (good && place >= 0) g_jobs[place] = j;
    unlock(&g_lock);
    if (good && place >= 0 && thread(work, j)) return id;
    if (good && place >= 0) { lock(&g_lock); g_jobs[place] = NULL; unlock(&g_lock); }
    drop_job(j);
    return 0;
}

// Ends a program and all that it started, and waits until its files are free.
void klisha_stop(int64_t id) {
    HANDLE done = NULL;
    lock(&g_lock);
    for (int i = 0; i < JOBS; i++) {
        if (!g_jobs[i] || g_jobs[i]->id != id) continue;
        DuplicateHandle(GetCurrentProcess(), g_jobs[i]->done, GetCurrentProcess(), &done, 0, FALSE, DUPLICATE_SAME_ACCESS);
        SetEvent(g_jobs[i]->stop);
    }
    unlock(&g_lock);
    if (done) { WaitForSingleObject(done, 3000); CloseHandle(done); }
}

double klisha_film_memory(int64_t tab);

// What the film of a tab takes, with the program that runs for it.
double klisha_memory(int64_t tab, int64_t id) {
    double all = klisha_film_memory(tab);
    struct { JOBOBJECT_BASIC_PROCESS_ID_LIST list; ULONG_PTR more[63]; } some = {0};
    lock(&g_lock);
    for (int i = 0; i < JOBS; i++) if (id > 0 && g_jobs[i] && g_jobs[i]->id == id) QueryInformationJobObject(g_jobs[i]->job, JobObjectBasicProcessIdList, &some, sizeof some, NULL);
    unlock(&g_lock);
    for (DWORD i = 0; i < some.list.NumberOfProcessIdsInList && i < 64; i++) {
        HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)some.list.ProcessIdList[i]);
        PROCESS_MEMORY_COUNTERS_EX m = {.cb = sizeof m};
        if (p && GetProcessMemoryInfo(p, (PROCESS_MEMORY_COUNTERS *)&m, sizeof m)) all += (double)m.PrivateUsage;
        if (p) CloseHandle(p);
    }
    return all;
}
