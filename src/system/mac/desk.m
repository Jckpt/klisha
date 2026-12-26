// What the Mac does with files and the clipboard.
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "hand.h"

int64_t klisha_paste(uint8_t *out, uint64_t room) {
    @autoreleasepool { return hand_over([NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString], out, room); }
}

int64_t klisha_save(const uint8_t *f, uint64_t fn, const uint8_t *w, uint64_t wn, const uint8_t *n, uint64_t nn, uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSFileManager *files = NSFileManager.defaultManager;
        NSURL *folder = [files URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject;
        NSString *name = text(n, nn), *stem = name.stringByDeletingPathExtension;
        __block NSURL *to = [folder URLByAppendingPathComponent:name];
        NSURL *(^words)(void) = ^{ return [to.URLByDeletingPathExtension URLByAppendingPathExtension:@"srt"]; };
        for (int i = 2; [files fileExistsAtPath:to.path] || (wn && [files fileExistsAtPath:words().path]); i++) to = [folder URLByAppendingPathComponent:[NSString stringWithFormat:@"%@ (%d).mp4", stem, i]];
        if (![files copyItemAtURL:[NSURL fileURLWithPath:text(f, fn)] toURL:to error:nil]) return 0;
        if (wn && ![[NSData dataWithContentsOfFile:text(w, wn)] writeToURL:words() atomically:YES]) return 0;
        return hand_over(to.path, out, room);
    }
}

// Shows a file in the Finder, or the folder it was in when it is not there any more.
void klisha_reveal(const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSURL *file = [NSURL fileURLWithPath:text(p, n)];
        if ([file checkResourceIsReachableAndReturnError:nil]) [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[ file ]];
        else [NSWorkspace.sharedWorkspace openURL:file.URLByDeletingLastPathComponent];
    }
}

// Where the app is, or nothing when the program runs without one.
int64_t klisha_home(uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSString *home = NSBundle.mainBundle.bundlePath;
        return [home.pathExtension isEqual:@"app"] ? hand_over(home, out, room) : 0;
    }
}

// Asks for a film on the disk.
int64_t klisha_choose(uint8_t *out, uint64_t room) {
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        NSMutableArray *kinds = [NSMutableArray arrayWithObject:UTTypeMovie];
        // The Mac does not count these among its films.
        for (NSString *end in @[ @"mkv", @"webm", @"flv", @"ogv" ]) [kinds addObject:[UTType typeWithFilenameExtension:end]];
        panel.allowedContentTypes = kinds;
        if ([panel runModal] != NSModalResponseOK) return 0;
        return hand_over(panel.URL.path, out, room);
    }
}
