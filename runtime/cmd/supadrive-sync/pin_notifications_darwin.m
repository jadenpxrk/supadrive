#import <Foundation/Foundation.h>

extern void supadriveGoHandlePinNotification(const char *name, const char *object);

// Runs a CFRunLoop on the calling thread so distributed notifications from the
// sandboxed Finder Sync appex are delivered; never returns.
void supadriveRunPinNotificationObserver(void) {
    @autoreleasepool {
        NSDistributedNotificationCenter *center = [NSDistributedNotificationCenter defaultCenter];
        NSArray<NSString *> *names = @[
            @"dev.supadrive.pin-path-changed",
            @"dev.supadrive.pin-state-request",
            @"dev.supadrive.copy-link",
        ];
        for (NSString *name in names) {
            [center addObserverForName:name
                                object:nil
                                 queue:nil
                            usingBlock:^(NSNotification *note) {
                NSString *object = [note.object isKindOfClass:[NSString class]] ? note.object : @"";
                supadriveGoHandlePinNotification(note.name.UTF8String, object.UTF8String);
            }];
        }
    }
    CFRunLoopRun();
}

void supadrivePostPinStateChanged(const char *payload) {
    @autoreleasepool {
        NSString *object = payload == NULL ? @"" : [NSString stringWithUTF8String:payload];
        [[NSDistributedNotificationCenter defaultCenter]
            postNotificationName:@"dev.supadrive.pin-state-changed"
                          object:object
                        userInfo:nil
              deliverImmediately:YES];
    }
}
