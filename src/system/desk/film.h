#pragma once
#include "canvas.h"

typedef enum { LOADING = 1, READY, BROKEN } State;  // 0 is no film at all

// A film in libmpv. For the main thread.
typedef struct Film Film;

// `cuts` are the parts that playing passes over, two numbers for each, in a film `length` seconds long. `headers` has a line for each.
Film *film_open(const char *video, const char *audio, const char *headers, const char *source, double ready_at, double length, const double *cuts, int count);
// Lets go of mpv and of the film.
void film_close(Film *f);
// Hears what mpv has to say. Everything below is as of the last time.
void film_listen(Film *f);

const char *film_source(Film *f);  // what it was opened with
State film_state(Film *f);
const char *film_why(Film *f);     // what went wrong, in the words of mpv
double film_duration(Film *f);
double film_width(Film *f);
double film_height(Film *f);
double film_time(Film *f);         // where it is, or is on its way to
bool film_seeking(Film *f);
bool film_waiting(Film *f);
bool film_playing(Film *f);
double film_memory(Film *f);       // about how many bytes of memory it takes
int film_parts(Film *f, double (*out)[2], int room);

void film_play(Film *f, bool on);
void film_seek(Film *f, double at);
void film_loud(Film *f, double volume);
void film_speed(Film *f, double speed);
// While its tab does not show, it keeps its place and its last picture, but little of what comes after.
void film_rest(Film *f, bool on);
// The room for its largest picture, in pixels.
void film_fit(Film *f, double wide, double tall);
// Where its pictures are, or NULL.
Canvas *film_canvas(Film *f);
