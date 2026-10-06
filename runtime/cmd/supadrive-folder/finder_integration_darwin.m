#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreServices/CoreServices.h>

bool supadriveSetFinderVolumeIcon(const char *mountPath, const char *iconPath) {
    @autoreleasepool {
        NSString *mount = [NSString stringWithUTF8String:mountPath];
        NSString *icon = [NSString stringWithUTF8String:iconPath];
        if (mount == nil || icon == nil) {
            return false;
        }
        NSImage *image = [[NSImage alloc] initWithContentsOfFile:icon];
        if (image == nil) {
            return false;
        }
        BOOL applied = [[NSWorkspace sharedWorkspace] setIcon:image forFile:mount options:0];
        if (applied) {
            [[NSWorkspace sharedWorkspace] noteFileSystemChanged:mount];
        }
        return applied;
    }
}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static IconRef supadriveCopyIconRef(NSString *iconPath) {
    if (iconPath.length == 0) {
        return NULL;
    }
    NSURL *url = [NSURL fileURLWithPath:iconPath];
    FSRef fsRef;
    if (!CFURLGetFSRef((__bridge CFURLRef)url, &fsRef)) {
        return NULL;
    }
    IconFamilyHandle iconFamily = NULL;
    if (ReadIconFromFSRef(&fsRef, &iconFamily) != noErr) {
        return NULL;
    }
    IconRef iconRef = NULL;
    OSStatus status = GetIconRefFromIconFamilyPtr(
        *iconFamily,
        GetHandleSize((Handle)iconFamily),
        &iconRef
    );
    DisposeHandle((Handle)iconFamily);
    if (status != noErr) {
        return NULL;
    }
    return iconRef;
}

static LSSharedFileListRef supadriveFavoriteList(void) {
    return LSSharedFileListCreate(
        kCFAllocatorDefault,
        kLSSharedFileListFavoriteItems,
        NULL
    );
}

static void supadriveRemoveMatchingFavorites(LSSharedFileListRef list, NSString *mount, NSString *name) {
    UInt32 seed = 0;
    CFArrayRef snapshot = LSSharedFileListCopySnapshot(list, &seed);
    if (snapshot == NULL) {
        return;
    }
    CFIndex count = CFArrayGetCount(snapshot);
    for (CFIndex index = 0; index < count; index++) {
        LSSharedFileListItemRef item = (LSSharedFileListItemRef)CFArrayGetValueAtIndex(snapshot, index);
        CFURLRef resolvedURL = LSSharedFileListItemCopyResolvedURL(
            item,
            kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes,
            NULL
        );
        NSString *resolvedPath = resolvedURL == NULL ? nil : [(__bridge NSURL *)resolvedURL path];
        CFStringRef copiedName = LSSharedFileListItemCopyDisplayName(item);
        NSString *itemName = copiedName == NULL ? nil : (__bridge NSString *)copiedName;
        bool matchesMountedPath = mount.length > 0 && [resolvedPath isEqualToString:mount];
        bool matchesName = name.length > 0 && itemName.length > 0 &&
            [itemName caseInsensitiveCompare:name] == NSOrderedSame;
        if (matchesMountedPath || matchesName) {
            LSSharedFileListItemRemove(list, item);
        }
        if (resolvedURL != NULL) {
            CFRelease(resolvedURL);
        }
        if (copiedName != NULL) {
            CFRelease(copiedName);
        }
    }
    CFRelease(snapshot);
}

bool supadrivePinFinderFavorite(const char *mountPath, const char *displayName, const char *iconPath) {
    @autoreleasepool {
        NSString *mount = [NSString stringWithUTF8String:mountPath];
        NSString *name = displayName == NULL ? nil : [NSString stringWithUTF8String:displayName];
        NSString *icon = iconPath == NULL ? nil : [NSString stringWithUTF8String:iconPath];
        if (mount == nil || mount.length == 0) {
            return false;
        }

        LSSharedFileListRef list = supadriveFavoriteList();
        if (list == NULL) {
            return false;
        }
        supadriveRemoveMatchingFavorites(list, mount, name);
        CFURLRef url = (__bridge CFURLRef)[NSURL fileURLWithPath:mount];
        CFStringRef itemName = name.length > 0 ? (__bridge CFStringRef)name : NULL;
        IconRef iconRef = supadriveCopyIconRef(icon);
        LSSharedFileListItemRef item = LSSharedFileListInsertItemURL(
            list,
            kLSSharedFileListItemLast,
            itemName,
            iconRef,
            url,
            NULL,
            NULL
        );
        bool pinned = item != NULL;
        if (item != NULL) {
            CFRelease(item);
        }
        if (iconRef != NULL) {
            ReleaseIconRef(iconRef);
        }
        CFRelease(list);
        return pinned;
    }
}

void supadriveNotifyFinderMountChanged(void) {
    @autoreleasepool {
        [[NSDistributedNotificationCenter defaultCenter]
            postNotificationName:@"dev.supadrive.finder.mount-path-changed"
                          object:nil
                        userInfo:nil
              deliverImmediately:YES];
    }
}

void supadrivePostFinderPinState(const char *payload) {
    @autoreleasepool {
        NSString *object = payload == NULL ? @"" : [NSString stringWithUTF8String:payload];
        [[NSDistributedNotificationCenter defaultCenter]
            postNotificationName:@"dev.supadrive.pin-state-changed"
                          object:object
                        userInfo:nil
              deliverImmediately:YES];
    }
}

void supadriveRemoveLegacyFinderFavorite(const char *mountPath, const char *displayName) {
    @autoreleasepool {
        NSString *mount = [NSString stringWithUTF8String:mountPath];
        NSString *name = displayName == NULL ? nil : [NSString stringWithUTF8String:displayName];
        if (mount == nil && name == nil) {
            return;
        }

        LSSharedFileListRef list = supadriveFavoriteList();
        if (list == NULL) {
            return;
        }
        supadriveRemoveMatchingFavorites(list, mount, name);
        CFRelease(list);
    }
}

#pragma clang diagnostic pop
