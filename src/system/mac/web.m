#import "web.h"
#import "hand.h"

// `headers` has a line for each.
static void fetch(NSURL *from, NSString *headers, void (^then)(NSData *data, NSURL *at)) {
    NSMutableURLRequest *ask = [NSMutableURLRequest requestWithURL:from];
    for (NSString *line in [headers componentsSeparatedByString:@"\r\n"]) {
        NSRange colon = [line rangeOfString:@": "];
        if (colon.length) [ask setValue:[line substringFromIndex:NSMaxRange(colon)] forHTTPHeaderField:[line substringToIndex:colon.location]];
    }
    [[NSURLSession.sharedSession dataTaskWithRequest:ask completionHandler:^(NSData *data, NSURLResponse *r, NSError *e) {
        (void)e;
        dispatch_async(dispatch_get_main_queue(), ^{ then(data, r.URL); });
    }] resume];
}

// The icon a page names for itself.
static NSURL *icon_in(NSData *page, NSURL *at) {
    NSString *all = page ? [[NSString alloc] initWithData:page encoding:NSUTF8StringEncoding] ?: [[NSString alloc] initWithData:page encoding:NSISOLatin1StringEncoding] : @"";
    NSRange whole = NSMakeRange(0, all.length);
    NSRegularExpression *link = [NSRegularExpression regularExpressionWithPattern:@"<link\\b(?=[^>]*\\brel=[\"']?(?:shortcut )?icon\\b)[^>]*\\bhref=(?:\"([^\"]+)\"|'([^']+)'|([^\\s>]+))" options:NSRegularExpressionCaseInsensitive error:nil];
    NSTextCheckingResult *found = [link firstMatchInString:all options:0 range:whole];
    for (NSUInteger i = 1; found && i <= 3; i++) {
        NSRange r = [found rangeAtIndex:i];
        if (r.length) return [NSURL URLWithString:[[all substringWithRange:r] stringByReplacingOccurrencesOfString:@"&amp;" withString:@"&"] relativeToURL:at];
    }
    return nil;
}

enum { SIGN = 32 };   // as in player.blood

// The picture in RGBA, or nothing when it is none.
static NSData *sign_from(NSData *data) {
    NSImage *image = data ? [[NSImage alloc] initWithData:data] : nil;
    if (!image.valid) return nil;
    NSMutableData *all = [NSMutableData dataWithLength:SIGN * SIGN * 4];
    uint8_t *px = all.mutableBytes;
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(px, SIGN, SIGN, 8, SIGN * 4, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:c flipped:NO];
    NSGraphicsContext.currentContext.imageInterpolation = NSImageInterpolationHigh;
    double most = MAX(image.size.width, image.size.height), w = SIGN * image.size.width / most, h = SIGN * image.size.height / most;
    [image drawInRect:NSMakeRect((SIGN - w) / 2, (SIGN - h) / 2, w, h)];
    NSGraphicsContext.currentContext = nil;
    CGContextRelease(c);
    CGColorSpaceRelease(rgb);
    // Blood wants the colours as they are without the transparency.
    for (int i = 0; i < SIGN * SIGN * 4; i += 4) if (px[i + 3]) for (int k = 0; k < 3; k++) px[i + k] = (uint8_t)MIN(255, px[i + k] * 255 / px[i + 3]);
    return all;
}

static NSURL *sign_file(NSString *site) {
    NSURL *all = [[NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:@"com.jckpt.klisha/signs"];
    [NSFileManager.defaultManager createDirectoryAtURL:all withIntermediateDirectories:YES attributes:nil error:nil];
    return [all URLByAppendingPathComponent:site];
}

static NSData *kept_sign(NSString *site) {
    NSURL *file = sign_file(site);
    NSDate *made = [NSFileManager.defaultManager attributesOfItemAtPath:file.path error:nil].fileModificationDate;
    NSData *sign = made && made.timeIntervalSinceNow > -30 * 86400 ? [NSData dataWithContentsOfURL:file] : nil;
    return sign.length == SIGN * SIGN * 4 ? sign : nil;
}

// Copies the icon of a site into `out`, or returns 0 while there is none. The first call for a site fetches it, from the usual
// place or from where the page says it is. It is kept on the disk for a month, so that it is there at once the next time.
int32_t klisha_sign(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    static NSMutableDictionary<NSString *, NSData *> *signs;
    @autoreleasepool {
        if (!signs) signs = [NSMutableDictionary new];
        NSString *site = text(p, n);
        NSData *known = signs[site] ?: (signs[site] = kept_sign(site));
        if (known) return hand_data(known, out, room) > 0;
        signs[site] = [NSData data];
        NSURL *home = [NSURL URLWithString:[NSString stringWithFormat:@"https://%@/", site]];
        if (!home) return 0;
        bool (^keep)(NSData *) = ^bool(NSData *data) {
            NSData *sign = sign_from(data);
            if (sign) { signs[site] = sign; [sign writeToURL:sign_file(site) atomically:YES]; }
            return sign;
        };
        fetch([NSURL URLWithString:@"favicon.ico" relativeToURL:home], nil, ^(NSData *data, NSURL *at) {
            (void)at;
            if (keep(data)) return;
            fetch(home, nil, ^(NSData *page, NSURL *there) {
                NSURL *icon = icon_in(page, there);
                if (icon) fetch(icon, nil, ^(NSData *named, NSURL *from) { (void)from; keep(named); });
            });
        });
        return 0;
    }
}

// Sheets of small pictures, each fetched when one of its pictures is first asked for.
CGImageRef klisha_picture(NSString *name, NSString *headers, int32_t col, int32_t row, int32_t cols, double tall) {
    static NSCache<NSString *, id> *sheets;   // a picture, or a note that it is on its way
    if (!sheets) { sheets = [NSCache new]; sheets.countLimit = 40; }
    id known = [sheets objectForKey:name];
    if (!known) {
        [sheets setObject:NSNull.null forKey:name];
        fetch([NSURL URLWithString:name], headers, ^(NSData *data, NSURL *from) {
            (void)from;
            NSBitmapImageRep *image = data ? [NSBitmapImageRep imageRepWithData:data] : nil;
            if (image) [sheets setObject:image forKey:name]; else [sheets removeObjectForKey:name];
        });
    }
    if (![known isKindOfClass:NSBitmapImageRep.class]) return NULL;
    // The last sheet may have fewer rows, so the height comes from the width.
    CGImageRef all = [known CGImage];
    double wide = (double)CGImageGetWidth(all) / cols;
    return CGImageCreateWithImageInRect(all, CGRectMake(col * wide, row * wide * tall, wide, wide * tall));
}

NSData *klisha_asked(NSString *name) {
    static NSMutableDictionary<NSString *, NSData *> *all;
    if (!all || all.count > 40) all = [NSMutableDictionary new];
    NSData *known = all[name];
    if (known) return known;
    NSURL *at = [NSURL URLWithString:name];
    all[name] = [NSData data];
    if ([@[ @"https", @"http" ] containsObject:at.scheme.lowercaseString ?: @""]) fetch(at, nil, ^(NSData *data, NSURL *from) { (void)from; if (data) all[name] = data; });
    return nil;
}

// What the web says at a place, or nothing while it has not answered.
int64_t klisha_page(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t room) {
    @autoreleasepool { return hand_data(klisha_asked(text(p, n)), out, room); }
}
