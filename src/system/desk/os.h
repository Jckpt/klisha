// What Linux and Windows do each in their own way. `linux/os.c` and `win/os.c` have it, and `desk` the rest, which is the same on both.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#ifdef _WIN32
#include <windows.h>
typedef SRWLOCK Lock;
typedef CONDITION_VARIABLE Bell;
#define LOCK_INIT SRWLOCK_INIT
#else
#include <pthread.h>
typedef pthread_mutex_t Lock;
typedef pthread_cond_t Bell;
#define LOCK_INIT PTHREAD_MUTEX_INITIALIZER
#endif

void lock_make(Lock *l);
void lock(Lock *l);
void unlock(Lock *l);
void bell_make(Bell *b);
void bell_wait(Bell *b, Lock *l);
void bell_ring(Bell *b);
// Runs `does` beside everything else. Nobody waits for its end.
bool thread(void (*does)(void *), void *with);

double now(void);      // seconds, from some moment on
double wall(void);     // Unix time

// Bytes that grow, with a zero after the last.
typedef struct { uint8_t *p; size_t n, room; } Bytes;
bool add(Bytes *b, const void *p, size_t n);
void drop(Bytes *b);
// A copy of what Blood hands over, ending with a zero.
char *text(const uint8_t *p, uint64_t n);
// Copies `n` bytes into `out` and returns how many, or 0 when they are too long.
int64_t hand_over(const void *p, size_t n, uint8_t *out, uint64_t room);

// libmpv, or NULL with the reason in `why`, and one of its functions.
void *mpv_library(char *why, size_t room);
void *mpv_function(void *library, const char *name);

// Runs a program without a window until it ends and takes what it prints, up to `most` bytes. Whether it went well.
bool run(const char *const *args, Bytes *out, size_t most);
// All names are UTF-8.
FILE *open_file(const char *path, const char *how);
bool file_there(const char *path);
double file_age(const char *path);  // in seconds, or -1 when it is not there
bool make_folder(const char *path);
// Where what was fetched may be kept, and where what was saved goes.
bool cache_folder(char *out, size_t room);
bool downloads_folder(char *out, size_t room);
#ifdef _WIN32
#define SLASH "\\"
#else
#define SLASH "/"
#endif

// The window, and the hand on the mouse.
typedef struct {
    double x, y;          // from the top left of the window, in points
    bool there;           // whether the system tells at all
    bool left;            // whether the button is down
    bool inside;          // whether nothing lies between the pointer and the window
    bool whole;           // whether the window is on the full screen
    bool front;           // whether the window has the keyboard
    double moved;         // when the mouse was last moved or pressed
} Hand;
typedef struct { uint64_t host; double wide, tall, scale; } Window;
extern Window g_window;
void look(Hand *h);
bool space_down(void);
void hide_pointer(bool on);
void keep_awake(bool on);
// Takes a file or a link that was chosen or dropped, for the next `klisha_dropped`. From any thread.
void bring(const char *what);
