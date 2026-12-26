#import <AppKit/AppKit.h>

// What is fetched from the web. Whatever is asked for the first time is on its way then, and there is nothing yet. For the main
// thread.
// What an address answers.
NSData *klisha_asked(NSString *name);
// A small picture out of a sheet of them. `tall` is how high it is for its width.
CF_RETURNS_RETAINED CGImageRef klisha_picture(NSString *sheet, NSString *headers, int32_t col, int32_t row, int32_t cols, double tall);
