#pragma once
#include "film.h"

// As in `view.blood`: the space around the film, and the bar above it.
#ifdef _WIN32
enum { BESIDE = 8, ABOVE = 32 };
#else
enum { BESIDE = 8, ABOVE = 40 };
#endif

// What of the films the window shows. `screen` is as `klisha_place` has it, and `fresh` whether the film is not to be seen yet.
typedef struct { int screen; int64_t tab; Film *film; bool fresh; const char *dusk; } Scene;
// Shows it under what Blood draws, where the system can.
void stage(const Scene *s);
