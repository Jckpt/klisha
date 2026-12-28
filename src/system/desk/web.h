#pragma once
#include "film.h"

// A picture on the web, or nothing while it is not there. The first call has it fetched, `headers` having a line for each.
bool web_picture(const char *address, const char *headers, Picture *out);
