#pragma once
#include "../desk/os.h"

// UTF-8 as Windows wants it, and back. To be freed.
wchar_t *wide(const char *s);
char *narrow(const wchar_t *s);
// Starts a program without a window, which gets `in`, `out` and `err` and none of our other handles. With `job` it cannot outlive that.
void find_programs(void);
bool start_program(const char *const *args, HANDLE in, HANDLE out, HANDLE err, HANDLE job, HANDLE *process, DWORD *pid);

// The window, and the name of the graphics card that its screen hangs on.
HWND window_handle(void);
bool window_card(char *out, size_t room);
