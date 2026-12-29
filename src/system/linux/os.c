// What Linux does for the app: threads, programs, files, and libmpv.
#include "../desk/os.h"
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

void lock_make(Lock *l) { pthread_mutex_init(l, NULL); }
void lock(Lock *l) { pthread_mutex_lock(l); }
void unlock(Lock *l) { pthread_mutex_unlock(l); }
void bell_make(Bell *b) { pthread_cond_init(b, NULL); }
void bell_wait(Bell *b, Lock *l) { pthread_cond_wait(b, l); }
void bell_ring(Bell *b) { pthread_cond_broadcast(b); }

typedef struct { void (*does)(void *); void *with; } Task;
static void *begin(void *p) {
    Task t = *(Task *)p;
    free(p);
    t.does(t.with);
    return NULL;
}
bool thread(void (*does)(void *), void *with) {
    Task *t = malloc(sizeof *t);
    if (!t) return false;
    *t = (Task){does, with};
    pthread_t id;
    if (pthread_create(&id, NULL, begin, t)) { free(t); return false; }
    pthread_detach(id);
    return true;
}

static double clock_at(clockid_t which) {
    struct timespec t;
    clock_gettime(which, &t);
    return (double)t.tv_sec + (double)t.tv_nsec / 1e9;
}
double now(void) { return clock_at(CLOCK_MONOTONIC); }
double wall(void) { return clock_at(CLOCK_REALTIME); }

void *mpv_library(char *why, size_t room) {
    void *library = dlopen("libmpv.so.2", RTLD_NOW | RTLD_LOCAL);
    if (!library) snprintf(why, room, "libmpv is missing. Install it with your package manager, as in: sudo apt install libmpv2");
    return library;
}
void *mpv_function(void *library, const char *name) { return dlsym(library, name); }

bool run(const char *const *args, Bytes *out, size_t most) {
    int ends[2];
    if (pipe2(ends, O_CLOEXEC)) return false;
    posix_spawn_file_actions_t files;
    posix_spawn_file_actions_init(&files);
    posix_spawn_file_actions_addopen(&files, 0, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_adddup2(&files, ends[1], 1);
    posix_spawn_file_actions_addopen(&files, 2, "/dev/null", O_WRONLY, 0);
    pid_t pid;
    int bad = posix_spawnp(&pid, args[0], &files, NULL, (char *const *)(uintptr_t)args, environ);
    posix_spawn_file_actions_destroy(&files);
    close(ends[1]);
    if (bad) { close(ends[0]); return false; }
    char some[65536];
    bool good = true;
    for (ssize_t n; (n = read(ends[0], some, sizeof some)) != 0;) {
        if (n < 0) { if (errno == EINTR) continue; good = false; break; }
        if (out && (out->n + (size_t)n > most || !add(out, some, (size_t)n))) { good = false; break; }
    }
    // One that still writes ends when nobody reads.
    close(ends[0]);
    int how = 0;
    while (waitpid(pid, &how, 0) < 0 && errno == EINTR) {}
    return good && WIFEXITED(how) && WEXITSTATUS(how) == 0;
}

FILE *open_file(const char *path, const char *how) { return fopen(path, how); }
bool file_there(const char *path) { return access(path, F_OK) == 0; }
double file_age(const char *path) {
    struct stat s;
    return stat(path, &s) ? -1 : wall() - (double)s.st_mtime;
}
bool make_folder(const char *path) {
    char some[1024];
    if (snprintf(some, sizeof some, "%s", path) >= (int)sizeof some) return false;
    for (char *c = some + 1; *c; c++) if (*c == '/') { *c = 0; mkdir(some, 0755); *c = '/'; }
    return mkdir(some, 0755) == 0 || errno == EEXIST;
}

bool cache_folder(char *out, size_t room) {
    const char *all = getenv("XDG_CACHE_HOME"), *home = getenv("HOME");
    if (all && *all == '/') snprintf(out, room, "%s/klisha", all); else if (home && *home) snprintf(out, room, "%s/.cache/klisha", home); else return false;
    return true;
}

bool downloads_folder(char *out, size_t room) {
    Bytes said = {0};
    bool good = run((const char *[]){"xdg-user-dir", "DOWNLOAD", NULL}, &said, 1000) && said.n > 1 && said.p[0] == '/';
    if (good) said.p[strcspn((char *)said.p, "\n")] = 0;
    const char *home = getenv("HOME");
    // It names the home itself when there is no such folder.
    if (good && !(home && !strcmp((char *)said.p, home))) snprintf(out, room, "%s", (char *)said.p);
    else if (home && *home) { snprintf(out, room, "%s/Downloads", home); good = true; } else good = false;
    drop(&said);
    return good && make_folder(out);
}

// What a program and all that it started take, in bytes.
static double memory_of(int pid) {
    char name[64], line[256];
    double all = 0;
    snprintf(name, sizeof name, "/proc/%d/smaps_rollup", pid);
    FILE *f = fopen(name, "r");
    while (f && fgets(line, sizeof line, f)) { double kb; if (sscanf(line, "Pss: %lf", &kb) == 1) { all = kb * 1024; break; } }
    if (f) fclose(f);
    snprintf(name, sizeof name, "/proc/%d/task/%d/children", pid, pid);
    f = fopen(name, "r");
    for (int child; f && fscanf(f, "%d", &child) == 1;) all += memory_of(child);
    if (f) fclose(f);
    return all;
}

double klisha_film_memory(int64_t tab);
double klisha_memory(int64_t tab, int64_t pid) { return klisha_film_memory(tab) + (pid > 0 ? memory_of((int)pid) : 0); }
