#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <libproc.h>
#import <stdatomic.h>
#import <string.h>
#import <math.h>

static NSString *const kARAggregateUIDPrefix = @"com.nsh.audiorouter.agg.";

static BOOL ar_os_at_least(NSInteger major, NSInteger minor) {
    NSOperatingSystemVersion v = { major, minor, 0 };
    return [[NSProcessInfo processInfo] isOperatingSystemAtLeastVersion:v];
}

// Real-time safe state shared with Core Audio IOProc (pure C, no ObjC/ARC in callback)
typedef struct {
    _Atomic float gain;
    _Atomic int muted;
    _Atomic float peakLevel;
} ARRealtimeState;

@interface ARRouteSession : NSObject
@property (nonatomic, copy) NSString *appKey;
@property (nonatomic, assign) pid_t pid;
@property (nonatomic, copy) NSString *bundleId;
@property (nonatomic, copy) NSString *targetDeviceUID;
@property (nonatomic, assign) AudioObjectID tapID;
@property (nonatomic, assign) AudioDeviceID aggregateDeviceID;
@property (nonatomic, assign) AudioDeviceIOProcID ioProcID;
@property (nonatomic, assign) ARRealtimeState *rtState;
@property (nonatomic, copy) NSString *status; // "active", "waiting", "error"
@property (nonatomic, copy, nullable) NSString *lastError;
@property (nonatomic, copy) NSArray<NSNumber *> *tappedObjectIDs;
@end

@implementation ARRouteSession
- (instancetype)init {
    self = [super init];
    if (self) {
        _tapID = kAudioObjectUnknown;
        _aggregateDeviceID = kAudioObjectUnknown;
        _ioProcID = NULL;
        _rtState = (ARRealtimeState *)calloc(1, sizeof(ARRealtimeState));
        atomic_init(&_rtState->gain, 1.0f);
        atomic_init(&_rtState->muted, 0);
        atomic_init(&_rtState->peakLevel, 0.0f);
        _status = @"idle";
        _tappedObjectIDs = @[];
    }
    return self;
}

- (void)stopAudio {
    if (_aggregateDeviceID != kAudioObjectUnknown && _ioProcID != NULL) {
        AudioDeviceStop(_aggregateDeviceID, _ioProcID);
        AudioDeviceDestroyIOProcID(_aggregateDeviceID, _ioProcID);
        _ioProcID = NULL;
    }
    if (_aggregateDeviceID != kAudioObjectUnknown) {
        AudioHardwareDestroyAggregateDevice(_aggregateDeviceID);
        _aggregateDeviceID = kAudioObjectUnknown;
    }
    if (_tapID != kAudioObjectUnknown) {
        if (ar_os_at_least(14, 2)) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
            AudioHardwareDestroyProcessTap(_tapID);
#pragma clang diagnostic pop
        }
        _tapID = kAudioObjectUnknown;
    }
    if (_rtState) {
        atomic_store_explicit(&_rtState->peakLevel, 0.0f, memory_order_relaxed);
    }
}

- (void)dealloc {
    [self stopAudio];
    if (_rtState) {
        free(_rtState);
        _rtState = NULL;
    }
}
@end

// Real-time Core Audio IOProc: copies tapped input audio to target output device with gain/mute + peak metering
static OSStatus ar_io_proc(
    AudioObjectID inDevice,
    const AudioTimeStamp *inNow,
    const AudioBufferList *inInputData,
    const AudioTimeStamp *inInputTime,
    AudioBufferList *outOutputData,
    const AudioTimeStamp *inOutputTime,
    void *inClientData
) {
    (void)inDevice;
    (void)inNow;
    (void)inInputTime;
    (void)inOutputTime;

    ARRealtimeState *state = (ARRealtimeState *)inClientData;
    if (!outOutputData || outOutputData->mNumberBuffers == 0) {
        return noErr;
    }

    int muted = state ? atomic_load_explicit(&state->muted, memory_order_relaxed) : 0;
    float gain = state ? atomic_load_explicit(&state->gain, memory_order_relaxed) : 1.0f;
    if (muted) {
        gain = 0.0f;
    }

    if (!inInputData || inInputData->mNumberBuffers == 0 || gain <= 0.0001f) {
        for (UInt32 b = 0; b < outOutputData->mNumberBuffers; b++) {
            if (outOutputData->mBuffers[b].mData && outOutputData->mBuffers[b].mDataByteSize > 0) {
                memset(outOutputData->mBuffers[b].mData, 0, outOutputData->mBuffers[b].mDataByteSize);
            }
        }
        if (state) {
            float prev = atomic_load_explicit(&state->peakLevel, memory_order_relaxed);
            atomic_store_explicit(&state->peakLevel, prev * 0.6f, memory_order_relaxed);
        }
        return noErr;
    }

    float peak = 0.0f;
    UInt32 inCount = inInputData->mNumberBuffers;
    UInt32 outCount = outOutputData->mNumberBuffers;

    // Case 1: Both interleaved (1 buffer each)
    if (inCount == 1 && outCount == 1) {
        const AudioBuffer *inBuf = &inInputData->mBuffers[0];
        AudioBuffer *outBuf = &outOutputData->mBuffers[0];
        const float *src = (const float *)inBuf->mData;
        float *dst = (float *)outBuf->mData;
        if (!src || !dst) return noErr;

        UInt32 inCh = inBuf->mNumberChannels > 0 ? inBuf->mNumberChannels : 1;
        UInt32 outCh = outBuf->mNumberChannels > 0 ? outBuf->mNumberChannels : 1;
        UInt32 inFrames = inBuf->mDataByteSize / (sizeof(float) * inCh);
        UInt32 outFrames = outBuf->mDataByteSize / (sizeof(float) * outCh);
        UInt32 frames = inFrames < outFrames ? inFrames : outFrames;

        if (inCh == outCh) {
            UInt32 totalSamples = frames * outCh;
            for (UInt32 i = 0; i < totalSamples; i++) {
                float s = src[i] * gain;
                if (s > 1.0f) s = 1.0f;
                else if (s < -1.0f) s = -1.0f;
                dst[i] = s;
                float a = fabsf(s);
                if (a > peak) peak = a;
            }
        } else {
            memset(dst, 0, outBuf->mDataByteSize);
            for (UInt32 f = 0; f < frames; f++) {
                for (UInt32 c = 0; c < outCh; c++) {
                    UInt32 sc = c < inCh ? c : (inCh == 1 ? 0 : c % inCh);
                    float s = src[f * inCh + sc] * gain;
                    if (s > 1.0f) s = 1.0f;
                    else if (s < -1.0f) s = -1.0f;
                    dst[f * outCh + c] = s;
                    float a = fabsf(s);
                    if (a > peak) peak = a;
                }
            }
        }
    }
    // Case 2: Non-interleaved output (multiple mono buffers)
    else if (outCount > 1) {
        for (UInt32 ob = 0; ob < outCount; ob++) {
            AudioBuffer *outBuf = &outOutputData->mBuffers[ob];
            float *dst = (float *)outBuf->mData;
            if (!dst) continue;
            UInt32 outFrames = outBuf->mDataByteSize / sizeof(float);

            if (inCount == 1) {
                // Input is interleaved, de-interleave into output buffers
                const AudioBuffer *inBuf = &inInputData->mBuffers[0];
                const float *src = (const float *)inBuf->mData;
                UInt32 inCh = inBuf->mNumberChannels > 0 ? inBuf->mNumberChannels : 1;
                UInt32 inFrames = inBuf->mDataByteSize / (sizeof(float) * inCh);
                UInt32 frames = inFrames < outFrames ? inFrames : outFrames;
                if (src && ob < inCh) {
                    for (UInt32 f = 0; f < frames; f++) {
                        float s = src[f * inCh + ob] * gain;
                        if (s > 1.0f) s = 1.0f;
                        else if (s < -1.0f) s = -1.0f;
                        dst[f] = s;
                        float a = fabsf(s);
                        if (a > peak) peak = a;
                    }
                    if (frames < outFrames) {
                        memset(dst + frames, 0, (outFrames - frames) * sizeof(float));
                    }
                } else {
                    memset(dst, 0, outBuf->mDataByteSize);
                }
            } else {
                // Both non-interleaved
                if (ob < inCount) {
                    const AudioBuffer *inBuf = &inInputData->mBuffers[ob];
                    const float *src = (const float *)inBuf->mData;
                    UInt32 inFrames = inBuf->mDataByteSize / sizeof(float);
                    UInt32 frames = inFrames < outFrames ? inFrames : outFrames;
                    if (src) {
                        for (UInt32 f = 0; f < frames; f++) {
                            float s = src[f] * gain;
                            if (s > 1.0f) s = 1.0f;
                            else if (s < -1.0f) s = -1.0f;
                            dst[f] = s;
                            float a = fabsf(s);
                            if (a > peak) peak = a;
                        }
                        if (frames < outFrames) {
                            memset(dst + frames, 0, (outFrames - frames) * sizeof(float));
                        }
                    } else {
                        memset(dst, 0, outBuf->mDataByteSize);
                    }
                } else {
                    memset(dst, 0, outBuf->mDataByteSize);
                }
            }
        }
    }
    // Case 3: Input non-interleaved, output interleaved
    else {
        AudioBuffer *outBuf = &outOutputData->mBuffers[0];
        float *dst = (float *)outBuf->mData;
        if (dst) {
            UInt32 outCh = outBuf->mNumberChannels > 0 ? outBuf->mNumberChannels : 1;
            UInt32 outFrames = outBuf->mDataByteSize / (sizeof(float) * outCh);
            memset(dst, 0, outBuf->mDataByteSize);
            for (UInt32 c = 0; c < outCh && c < inCount; c++) {
                const AudioBuffer *inBuf = &inInputData->mBuffers[c];
                const float *src = (const float *)inBuf->mData;
                if (!src) continue;
                UInt32 inFrames = inBuf->mDataByteSize / sizeof(float);
                UInt32 frames = inFrames < outFrames ? inFrames : outFrames;
                for (UInt32 f = 0; f < frames; f++) {
                    float s = src[f] * gain;
                    if (s > 1.0f) s = 1.0f;
                    else if (s < -1.0f) s = -1.0f;
                    dst[f * outCh + c] = s;
                    float a = fabsf(s);
                    if (a > peak) peak = a;
                }
            }
        }
    }

    if (state) {
        float prev = atomic_load_explicit(&state->peakLevel, memory_order_relaxed);
        float smoothed = peak > prev ? peak : (prev * 0.72f + peak * 0.28f);
        atomic_store_explicit(&state->peakLevel, smoothed, memory_order_relaxed);
    }

    return noErr;
}

// Global manager state
static NSMutableDictionary<NSString *, ARRouteSession *> *gRoutes = nil;
static NSMutableDictionary<NSString *, NSString *> *gIconCache = nil;
static NSString *gIconDir = nil;
static NSLock *gLock = nil;
static dispatch_once_t gInitOnce;

static void ar_cleanup_atexit(void) {
    if (!gLock || !gRoutes) return;
    [gLock lock];
    for (ARRouteSession *session in [gRoutes allValues]) {
        [session stopAudio];
    }
    [gRoutes removeAllObjects];
    [gLock unlock];
}

static void ar_ensure_init(void) {
    dispatch_once(&gInitOnce, ^{
        gRoutes = [NSMutableDictionary dictionary];
        gIconCache = [NSMutableDictionary dictionary];
        gIconDir = [NSTemporaryDirectory() stringByAppendingPathComponent:@"audiorouter-icons"];
        [[NSFileManager defaultManager] createDirectoryAtPath:gIconDir
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:nil];
        gLock = [[NSLock alloc] init];
        atexit(ar_cleanup_atexit);
    });
}

// Render and cache an NSRunningApplication's icon as an 80x80 PNG file:// URI (O(1) on subsequent polls)
static NSString *ar_cached_app_icon_uri(NSString *key, NSRunningApplication *app) {
    if (!key || key.length == 0 || !app) return @"";

    [gLock lock];
    NSString *cached = gIconCache[key];
    [gLock unlock];
    if (cached) return cached;

    NSImage *icon = app.icon;
    if (!icon && app.bundleURL.path.length > 0) {
        icon = [[NSWorkspace sharedWorkspace] iconForFile:app.bundleURL.path];
    }
    if (!icon) {
        [gLock lock];
        gIconCache[key] = @"";
        [gLock unlock];
        return @"";
    }

    // Sanitize key for filename
    NSMutableString *safe = [NSMutableString stringWithCapacity:key.length];
    for (NSUInteger i = 0; i < key.length; i++) {
        unichar c = [key characterAtIndex:i];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_') {
            [safe appendFormat:@"%C", c];
        } else {
            [safe appendString:@"_"];
        }
    }
    NSString *filePath = [gIconDir stringByAppendingPathComponent:[safe stringByAppendingString:@".png"]];
    NSString *uri = [NSURL fileURLWithPath:filePath].absoluteString ?: @"";

    if (![[NSFileManager defaultManager] fileExistsAtPath:filePath]) {
        const NSInteger px = 80; // 40pt @2x Retina
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:px
                          pixelsHigh:px
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSCalibratedRGBColorSpace
                         bytesPerRow:0
                        bitsPerPixel:0];
        if (rep) {
            rep.size = NSMakeSize(px, px);
            [NSGraphicsContext saveGraphicsState];
            NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
            [NSGraphicsContext setCurrentContext:ctx];
            ctx.imageInterpolation = NSImageInterpolationHigh;
            [icon drawInRect:NSMakeRect(0, 0, px, px)
                    fromRect:NSZeroRect
                   operation:NSCompositingOperationCopy
                    fraction:1.0];
            [NSGraphicsContext restoreGraphicsState];

            NSData *pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (pngData && pngData.length > 0) {
                [pngData writeToFile:filePath atomically:YES];
            } else {
                uri = @"";
            }
        } else {
            uri = @"";
        }
    }

    [gLock lock];
    gIconCache[key] = uri;
    [gLock unlock];
    return uri;
}

// Helper: Core Audio property readers
static NSString *ar_get_string_prop(AudioObjectID objID, AudioObjectPropertySelector selector, AudioObjectPropertyScope scope) {
    AudioObjectPropertyAddress addr = { selector, scope, kAudioObjectPropertyElementMain };
    if (!AudioObjectHasProperty(objID, &addr)) return nil;
    CFStringRef cfStr = NULL;
    UInt32 size = sizeof(CFStringRef);
    OSStatus err = AudioObjectGetPropertyData(objID, &addr, 0, NULL, &size, &cfStr);
    if (err != noErr || !cfStr) return nil;
    return (__bridge_transfer NSString *)cfStr;
}

static UInt32 ar_get_u32_prop(AudioObjectID objID, AudioObjectPropertySelector selector, AudioObjectPropertyScope scope, UInt32 fallback) {
    AudioObjectPropertyAddress addr = { selector, scope, kAudioObjectPropertyElementMain };
    if (!AudioObjectHasProperty(objID, &addr)) return fallback;
    UInt32 val = fallback;
    UInt32 size = sizeof(UInt32);
    if (AudioObjectGetPropertyData(objID, &addr, 0, NULL, &size, &val) != noErr) return fallback;
    return val;
}

static Float64 ar_get_f64_prop(AudioObjectID objID, AudioObjectPropertySelector selector, AudioObjectPropertyScope scope, Float64 fallback) {
    AudioObjectPropertyAddress addr = { selector, scope, kAudioObjectPropertyElementMain };
    if (!AudioObjectHasProperty(objID, &addr)) return fallback;
    Float64 val = fallback;
    UInt32 size = sizeof(Float64);
    if (AudioObjectGetPropertyData(objID, &addr, 0, NULL, &size, &val) != noErr) return fallback;
    return val;
}

static UInt32 ar_get_output_channels(AudioDeviceID devID) {
    AudioObjectPropertyAddress addr = {
        kAudioDevicePropertyStreamConfiguration,
        kAudioDevicePropertyScopeOutput,
        kAudioObjectPropertyElementMain
    };
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(devID, &addr, 0, NULL, &size) != noErr || size == 0) {
        return 0;
    }
    AudioBufferList *list = (AudioBufferList *)malloc(size);
    if (!list) return 0;
    UInt32 channels = 0;
    if (AudioObjectGetPropertyData(devID, &addr, 0, NULL, &size, list) == noErr) {
        for (UInt32 i = 0; i < list->mNumberBuffers; i++) {
            channels += list->mBuffers[i].mNumberChannels;
        }
    }
    free(list);
    return channels;
}

static AudioDeviceID ar_get_default_output_device(void) {
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    AudioDeviceID devID = kAudioObjectUnknown;
    UInt32 size = sizeof(AudioDeviceID);
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, &devID);
    return devID;
}

static NSString *ar_transport_name(UInt32 transport) {
    switch (transport) {
        case kAudioDeviceTransportTypeBuiltIn:
            return @"builtin";
        case kAudioDeviceTransportTypeBluetooth:
        case kAudioDeviceTransportTypeBluetoothLE:
            return @"bluetooth";
        case kAudioDeviceTransportTypeAirPlay:
            return @"airplay";
        case kAudioDeviceTransportTypeUSB:
            return @"usb";
        case kAudioDeviceTransportTypeHDMI:
        case kAudioDeviceTransportTypeDisplayPort:
            return @"hdmi";
        case kAudioDeviceTransportTypeVirtual:
        case kAudioDeviceTransportTypeAggregate:
            return @"virtual";
        default:
            return @"other";
    }
}

static char *ar_json_to_cstr(id obj) {
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!data || err) {
        return strdup("[]");
    }
    NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return strdup([str UTF8String]);
}

// Helper: Get parent PID via libproc
static pid_t ar_parent_pid(pid_t pid) {
    struct proc_bsdinfo info;
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info)) {
        return (pid_t)info.pbi_ppid;
    }
    return 0;
}

// Helper: Get process name via libproc
static NSString *ar_proc_name(pid_t pid) {
    char buf[PROC_PIDPATHINFO_MAXSIZE];
    if (proc_name(pid, buf, sizeof(buf)) > 0) {
        return [NSString stringWithUTF8String:buf];
    }
    return nil;
}

// Helper: Enumerate Core Audio process objects
static NSArray<NSDictionary *> *ar_get_audio_process_objects(void) {
    NSMutableArray<NSDictionary *> *result = [NSMutableArray array];
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyProcessObjectList,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &size) != noErr || size == 0) {
        return result;
    }
    UInt32 count = size / sizeof(AudioObjectID);
    AudioObjectID *ids = (AudioObjectID *)malloc(size);
    if (!ids) return result;

    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, ids) == noErr) {
        pid_t selfPid = getpid();
        for (UInt32 i = 0; i < count; i++) {
            AudioObjectID objID = ids[i];
            pid_t pid = (pid_t)ar_get_u32_prop(objID, kAudioProcessPropertyPID, kAudioObjectPropertyScopeGlobal, 0);
            if (pid <= 0 || pid == selfPid) continue;

            NSString *bundleId = ar_get_string_prop(objID, kAudioProcessPropertyBundleID, kAudioObjectPropertyScopeGlobal) ?: @"";
            UInt32 isRunningOutput = ar_get_u32_prop(objID, kAudioProcessPropertyIsRunningOutput, kAudioObjectPropertyScopeGlobal, 0);
            UInt32 isRunning = ar_get_u32_prop(objID, kAudioProcessPropertyIsRunning, kAudioObjectPropertyScopeGlobal, 0);

            [result addObject:@{
                @"objectID": @(objID),
                @"pid": @(pid),
                @"bundleId": bundleId,
                @"isRunningOutput": @(isRunningOutput != 0),
                @"isRunning": @(isRunning != 0),
            }];
        }
    }
    free(ids);
    return result;
}

// Find all Core Audio process object IDs belonging to an app (by pid, bundleId prefix, or parent chain)
static NSArray<NSNumber *> *ar_find_object_ids_for_app(pid_t appPid, NSString *bundleId) {
    NSArray<NSDictionary *> *procObjs = ar_get_audio_process_objects();
    NSMutableArray<NSNumber *> *matched = [NSMutableArray array];
    NSMutableSet<NSNumber *> *seen = [NSMutableSet set];

    for (NSDictionary *p in procObjs) {
        pid_t pPid = [p[@"pid"] intValue];
        NSString *pBundle = p[@"bundleId"];
        NSNumber *objID = p[@"objectID"];

        BOOL match = NO;
        if (appPid > 0 && pPid == appPid) {
            match = YES;
        } else if (bundleId.length > 0 && pBundle.length > 0) {
            if ([pBundle isEqualToString:bundleId] ||
                [pBundle hasPrefix:[bundleId stringByAppendingString:@"."]]) {
                match = YES;
            }
        }
        // Check parent PID chain up to 3 levels (e.g. Electron / Chromium / WebKit helpers)
        if (!match && appPid > 0) {
            pid_t cur = pPid;
            for (int depth = 0; depth < 3 && cur > 1; depth++) {
                pid_t ppid = ar_parent_pid(cur);
                if (ppid == appPid) {
                    match = YES;
                    break;
                }
                cur = ppid;
            }
        }

        if (match && ![seen containsObject:objID]) {
            [seen addObject:objID];
            [matched addObject:objID];
        }
    }

    return matched;
}

// Internal: start or rebuild tap + aggregate device for a route session (caller holds gLock)
static BOOL ar_activate_session_locked(ARRouteSession *session) {
    if (ar_os_at_least(14, 2)) {
        [session stopAudio];

        NSArray<NSNumber *> *objIDs = ar_find_object_ids_for_app(session.pid, session.bundleId);
        session.tappedObjectIDs = objIDs;

        BOOL hasMacOS26BundleTap = ar_os_at_least(26, 0) && session.bundleId.length > 0;

        if (objIDs.count == 0 && !hasMacOS26BundleTap) {
            session.status = @"waiting";
            session.lastError = nil;
            return YES;
        }

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        CATapDescription *tapDesc = [[CATapDescription alloc] initStereoMixdownOfProcesses:objIDs];
        NSUUID *tapUUID = [NSUUID UUID];
        tapDesc.UUID = tapUUID;
        tapDesc.name = [NSString stringWithFormat:@"AudioRouter Tap (%@)", session.appKey];
        tapDesc.privateTap = YES;
        tapDesc.exclusive = NO;
        tapDesc.muteBehavior = CATapMutedWhenTapped;

        if (hasMacOS26BundleTap && [tapDesc respondsToSelector:@selector(setBundleIDs:)]) {
            tapDesc.bundleIDs = @[session.bundleId];
            if ([tapDesc respondsToSelector:@selector(setProcessRestoreEnabled:)]) {
                tapDesc.processRestoreEnabled = YES;
            }
        }

        AudioObjectID tapID = kAudioObjectUnknown;
        OSStatus err = AudioHardwareCreateProcessTap(tapDesc, &tapID);
#pragma clang diagnostic pop
        if (err != noErr || tapID == kAudioObjectUnknown) {
            session.status = @"error";
            session.lastError = [NSString stringWithFormat:@"AudioHardwareCreateProcessTap failed (OSStatus %d). 请在「系统设置 → 隐私与安全性 → 录屏与系统录音」中授权 AudioRouter。", (int)err];
            return NO;
        }
        session.tapID = tapID;

        NSString *aggUID = [NSString stringWithFormat:@"%@%@", kARAggregateUIDPrefix, [NSUUID UUID].UUIDString];
        NSDictionary *aggDesc = @{
            @(kAudioAggregateDeviceNameKey): [NSString stringWithFormat:@"AudioRouter (%@)", session.appKey],
            @(kAudioAggregateDeviceUIDKey): aggUID,
            @(kAudioAggregateDeviceIsPrivateKey): @YES,
            @(kAudioAggregateDeviceIsStackedKey): @NO,
            @(kAudioAggregateDeviceTapAutoStartKey): @YES,
            @(kAudioAggregateDeviceMainSubDeviceKey): session.targetDeviceUID,
            @(kAudioAggregateDeviceClockDeviceKey): session.targetDeviceUID,
            @(kAudioAggregateDeviceSubDeviceListKey): @[
                @{
                    @(kAudioSubDeviceUIDKey): session.targetDeviceUID,
                }
            ],
            @(kAudioAggregateDeviceTapListKey): @[
                @{
                    @(kAudioSubTapUIDKey): tapUUID.UUIDString,
                    @(kAudioSubTapDriftCompensationKey): @YES,
                }
            ],
        };

        AudioDeviceID aggID = kAudioObjectUnknown;
        err = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)aggDesc, &aggID);
        if (err != noErr || aggID == kAudioObjectUnknown) {
            [session stopAudio];
            session.status = @"error";
            session.lastError = [NSString stringWithFormat:@"创建聚合输出设备失败 (OSStatus %d)，请确认目标设备已连接。", (int)err];
            return NO;
        }
        session.aggregateDeviceID = aggID;

        AudioDeviceIOProcID ioProcID = NULL;
        err = AudioDeviceCreateIOProcID(aggID, ar_io_proc, session.rtState, &ioProcID);
        if (err != noErr || ioProcID == NULL) {
            [session stopAudio];
            session.status = @"error";
            session.lastError = [NSString stringWithFormat:@"绑定音频回调失败 (OSStatus %d)", (int)err];
            return NO;
        }
        session.ioProcID = ioProcID;

        err = AudioDeviceStart(aggID, ioProcID);
        if (err != noErr) {
            [session stopAudio];
            session.status = @"error";
            session.lastError = [NSString stringWithFormat:@"启动音频路由失败 (OSStatus %d)", (int)err];
            return NO;
        }

        session.status = @"active";
        session.lastError = nil;
        return YES;
    } else {
        session.status = @"error";
        session.lastError = @"需要 macOS 14.2 或更高版本以支持单应用音频分流。";
        return NO;
    }
}

// ============================================================================
// C ABI exported to Rust
// ============================================================================

void ar_free_string(char *ptr) {
    if (ptr) free(ptr);
}

int ar_is_supported(void) {
    return ar_os_at_least(14, 2) ? 1 : 0;
}

char *ar_list_devices_json(void) {
    @autoreleasepool {
        ar_ensure_init();
        NSMutableArray *devices = [NSMutableArray array];

        AudioObjectPropertyAddress addr = {
            kAudioHardwarePropertyDevices,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        UInt32 size = 0;
        if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &size) != noErr || size == 0) {
            return ar_json_to_cstr(devices);
        }

        UInt32 count = size / sizeof(AudioDeviceID);
        AudioDeviceID *devIDs = (AudioDeviceID *)malloc(size);
        if (!devIDs) return ar_json_to_cstr(devices);

        AudioDeviceID defaultID = ar_get_default_output_device();

        if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, devIDs) == noErr) {
            for (UInt32 i = 0; i < count; i++) {
                AudioDeviceID devID = devIDs[i];
                UInt32 outCh = ar_get_output_channels(devID);
                if (outCh == 0) continue;

                NSString *uid = ar_get_string_prop(devID, kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal) ?: @"";
                if ([uid hasPrefix:kARAggregateUIDPrefix]) continue;

                UInt32 isHidden = ar_get_u32_prop(devID, kAudioDevicePropertyIsHidden, kAudioObjectPropertyScopeGlobal, 0);
                if (isHidden != 0) continue;

                NSString *name = ar_get_string_prop(devID, kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal) ?: @"Unknown Device";
                UInt32 transport = ar_get_u32_prop(devID, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, 0);
                Float64 sampleRate = ar_get_f64_prop(devID, kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, 48000.0);

                [devices addObject:@{
                    @"id": @(devID),
                    @"uid": uid,
                    @"name": name,
                    @"transport": ar_transport_name(transport),
                    @"isDefault": @(devID == defaultID),
                    @"channels": @(outCh),
                    @"sampleRate": @((int)sampleRate),
                }];
            }
        }
        free(devIDs);

        // Sort: default first, then builtin, bluetooth, usb, airplay, others alphabetically
        [devices sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
            BOOL da = [a[@"isDefault"] boolValue];
            BOOL db = [b[@"isDefault"] boolValue];
            if (da != db) return da ? NSOrderedAscending : NSOrderedDescending;
            return [a[@"name"] localizedCaseInsensitiveCompare:b[@"name"]];
        }];

        return ar_json_to_cstr(devices);
    }
}

char *ar_set_default_device_json(const char *device_uid_c) {
    @autoreleasepool {
        if (!device_uid_c) {
            return ar_json_to_cstr(@{@"ok": @NO, @"error": @"Empty device UID"});
        }
        NSString *targetUID = [NSString stringWithUTF8String:device_uid_c];

        AudioObjectPropertyAddress addr = {
            kAudioHardwarePropertyDevices,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        UInt32 size = 0;
        if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &size) != noErr || size == 0) {
            return ar_json_to_cstr(@{@"ok": @NO, @"error": @"无法读取音频设备列表"});
        }
        UInt32 count = size / sizeof(AudioDeviceID);
        AudioDeviceID *devIDs = (AudioDeviceID *)malloc(size);
        AudioDeviceID foundID = kAudioObjectUnknown;
        if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, devIDs) == noErr) {
            for (UInt32 i = 0; i < count; i++) {
                NSString *uid = ar_get_string_prop(devIDs[i], kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal);
                if ([uid isEqualToString:targetUID]) {
                    foundID = devIDs[i];
                    break;
                }
            }
        }
        free(devIDs);

        if (foundID == kAudioObjectUnknown) {
            return ar_json_to_cstr(@{@"ok": @NO, @"error": @"找不到指定的音频设备"});
        }

        AudioObjectPropertyAddress defAddr = {
            kAudioHardwarePropertyDefaultOutputDevice,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        OSStatus err = AudioObjectSetPropertyData(kAudioObjectSystemObject, &defAddr, 0, NULL, sizeof(AudioDeviceID), &foundID);
        if (err != noErr) {
            return ar_json_to_cstr(@{
                @"ok": @NO,
                @"error": [NSString stringWithFormat:@"切换系统默认设备失败 (OSStatus %d)", (int)err]
            });
        }
        return ar_json_to_cstr(@{@"ok": @YES});
    }
}

char *ar_list_apps_json(void) {
    @autoreleasepool {
        ar_ensure_init();
        pid_t selfPid = getpid();

        // 1. Collect all Core Audio process objects
        NSArray<NSDictionary *> *procObjs = ar_get_audio_process_objects();

        // 2. Collect regular GUI apps
        NSMutableDictionary<NSString *, NSMutableDictionary *> *appsByKey = [NSMutableDictionary dictionary];
        NSMutableDictionary<NSNumber *, NSString *> *pidToKey = [NSMutableDictionary dictionary];
        NSMutableDictionary<NSString *, NSString *> *bundleToKey = [NSMutableDictionary dictionary];

        NSArray<NSRunningApplication *> *runningApps = [NSWorkspace sharedWorkspace].runningApplications;
        for (NSRunningApplication *app in runningApps) {
            if (app.processIdentifier == selfPid) continue;
            if (app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
            if (app.terminated) continue;

            NSString *bundleId = app.bundleIdentifier ?: @"";
            NSString *name = app.localizedName ?: (bundleId.length > 0 ? bundleId : [NSString stringWithFormat:@"PID %d", app.processIdentifier]);
            NSString *key = bundleId.length > 0 ? bundleId : [NSString stringWithFormat:@"pid:%d", app.processIdentifier];

            if (!appsByKey[key]) {
                NSString *iconUri = ar_cached_app_icon_uri(key, app);
                appsByKey[key] = [NSMutableDictionary dictionaryWithDictionary:@{
                    @"key": key,
                    @"name": name,
                    @"bundleId": bundleId,
                    @"pid": @(app.processIdentifier),
                    @"iconUri": iconUri ?: @"",
                    @"isPlaying": @NO,
                    @"hasAudioProcess": @NO,
                    @"processCount": @(0),
                }];
            }
            pidToKey[@(app.processIdentifier)] = key;
            if (bundleId.length > 0) {
                bundleToKey[bundleId] = key;
            }
        }

        // 3. Map Core Audio process objects onto GUI apps (or add standalone audio processes)
        for (NSDictionary *p in procObjs) {
            pid_t pPid = [p[@"pid"] intValue];
            NSString *pBundle = p[@"bundleId"];
            BOOL isPlaying = [p[@"isRunningOutput"] boolValue];

            NSString *matchedKey = pidToKey[@(pPid)];
            if (!matchedKey && pBundle.length > 0) {
                matchedKey = bundleToKey[pBundle];
                if (!matchedKey) {
                    // Match helper bundle IDs like com.google.Chrome.helper -> com.google.Chrome
                    for (NSString *knownBundle in bundleToKey) {
                        if ([pBundle hasPrefix:[knownBundle stringByAppendingString:@"."]]) {
                            matchedKey = bundleToKey[knownBundle];
                            break;
                        }
                    }
                }
            }
            if (!matchedKey) {
                // Walk parent PID chain
                pid_t cur = pPid;
                for (int d = 0; d < 3 && cur > 1; d++) {
                    pid_t ppid = ar_parent_pid(cur);
                    if (pidToKey[@(ppid)]) {
                        matchedKey = pidToKey[@(ppid)];
                        break;
                    }
                    cur = ppid;
                }
            }

            if (matchedKey) {
                NSMutableDictionary *entry = appsByKey[matchedKey];
                entry[@"hasAudioProcess"] = @YES;
                entry[@"processCount"] = @([entry[@"processCount"] intValue] + 1);
                if (isPlaying) {
                    entry[@"isPlaying"] = @YES;
                }
            } else if (isPlaying) {
                // Standalone audio process (e.g., CLI player like mpv/afplay or background agent playing audio)
                NSString *procName = ar_proc_name(pPid) ?: (pBundle.length > 0 ? pBundle : [NSString stringWithFormat:@"Process %d", pPid]);
                if ([procName isEqualToString:@"coreaudiod"]) continue;
                NSString *key = pBundle.length > 0 ? pBundle : [NSString stringWithFormat:@"pid:%d", pPid];
                NSMutableDictionary *entry = appsByKey[key];
                if (!entry) {
                    entry = [NSMutableDictionary dictionaryWithDictionary:@{
                        @"key": key,
                        @"name": procName,
                        @"bundleId": pBundle ?: @"",
                        @"pid": @(pPid),
                        @"iconUri": @"",
                        @"isPlaying": @YES,
                        @"hasAudioProcess": @YES,
                        @"processCount": @(1),
                    }];
                    appsByKey[key] = entry;
                } else {
                    entry[@"isPlaying"] = @YES;
                    entry[@"hasAudioProcess"] = @YES;
                    entry[@"processCount"] = @([entry[@"processCount"] intValue] + 1);
                }
            }
        }

        // 4. Attach active route state (and retry any waiting routes whose audio process just appeared)
        [gLock lock];
        for (NSString *key in appsByKey) {
            NSMutableDictionary *entry = appsByKey[key];
            ARRouteSession *session = gRoutes[key];
            if (session) {
                // If waiting and process now has audio, auto-activate!
                if ([session.status isEqualToString:@"waiting"] && [entry[@"hasAudioProcess"] boolValue]) {
                    session.pid = [entry[@"pid"] intValue];
                    ar_activate_session_locked(session);
                }
                entry[@"routedDeviceUid"] = session.targetDeviceUID ?: @"";
                entry[@"volume"] = @(atomic_load_explicit(&session.rtState->gain, memory_order_relaxed));
                entry[@"muted"] = @(atomic_load_explicit(&session.rtState->muted, memory_order_relaxed) != 0);
                entry[@"peakLevel"] = @(atomic_load_explicit(&session.rtState->peakLevel, memory_order_relaxed));
                entry[@"routeStatus"] = session.status ?: @"idle";
                entry[@"routeError"] = session.lastError ?: @"";
            } else {
                entry[@"routedDeviceUid"] = @"";
                entry[@"volume"] = @(1.0);
                entry[@"muted"] = @NO;
                entry[@"peakLevel"] = @(0.0);
                entry[@"routeStatus"] = @"default";
                entry[@"routeError"] = @"";
            }
        }
        [gLock unlock];

        NSMutableArray *result = [NSMutableArray arrayWithArray:[appsByKey allValues]];
        [result sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
            BOOL ra = [a[@"routedDeviceUid"] length] > 0;
            BOOL rb = [b[@"routedDeviceUid"] length] > 0;
            if (ra != rb) return ra ? NSOrderedAscending : NSOrderedDescending;

            BOOL pa = [a[@"isPlaying"] boolValue];
            BOOL pb = [b[@"isPlaying"] boolValue];
            if (pa != pb) return pa ? NSOrderedAscending : NSOrderedDescending;

            BOOL ha = [a[@"hasAudioProcess"] boolValue];
            BOOL hb = [b[@"hasAudioProcess"] boolValue];
            if (ha != hb) return ha ? NSOrderedAscending : NSOrderedDescending;

            return [a[@"name"] localizedCaseInsensitiveCompare:b[@"name"]];
        }];

        return ar_json_to_cstr(result);
    }
}

char *ar_set_app_route_json(
    const char *app_key_c,
    int pid,
    const char *bundle_id_c,
    const char *device_uid_c,
    double volume,
    int muted
) {
    @autoreleasepool {
        ar_ensure_init();
        if (!app_key_c || strlen(app_key_c) == 0) {
            return ar_json_to_cstr(@{@"ok": @NO, @"status": @"error", @"error": @"Invalid app key"});
        }
        NSString *appKey = [NSString stringWithUTF8String:app_key_c];
        NSString *bundleId = bundle_id_c ? [NSString stringWithUTF8String:bundle_id_c] : @"";
        NSString *deviceUid = device_uid_c ? [NSString stringWithUTF8String:device_uid_c] : @"";

        [gLock lock];
        // Clear route if empty or "default"
        if (deviceUid.length == 0 || [deviceUid isEqualToString:@"default"]) {
            ARRouteSession *existing = gRoutes[appKey];
            if (existing) {
                [existing stopAudio];
                [gRoutes removeObjectForKey:appKey];
            }
            [gLock unlock];
            return ar_json_to_cstr(@{@"ok": @YES, @"status": @"default", @"error": @""});
        }

        ARRouteSession *session = gRoutes[appKey];
        if (!session) {
            session = [[ARRouteSession alloc] init];
            session.appKey = appKey;
            gRoutes[appKey] = session;
        }
        session.pid = (pid_t)pid;
        session.bundleId = bundleId;
        session.targetDeviceUID = deviceUid;

        float clampedVol = (float)fmax(0.0, fmin(2.0, volume));
        atomic_store_explicit(&session.rtState->gain, clampedVol, memory_order_relaxed);
        atomic_store_explicit(&session.rtState->muted, muted ? 1 : 0, memory_order_relaxed);

        BOOL ok = ar_activate_session_locked(session);
        NSString *status = session.status ?: @"error";
        NSString *errMsg = session.lastError ?: @"";
        if (!ok) {
            [gRoutes removeObjectForKey:appKey];
        }
        [gLock unlock];

        return ar_json_to_cstr(@{
            @"ok": @(ok),
            @"status": status,
            @"error": errMsg,
        });
    }
}

int ar_set_app_volume(const char *app_key_c, double volume, int muted) {
    @autoreleasepool {
        ar_ensure_init();
        if (!app_key_c) return 0;
        NSString *appKey = [NSString stringWithUTF8String:app_key_c];
        [gLock lock];
        ARRouteSession *session = gRoutes[appKey];
        int found = 0;
        if (session && session.rtState) {
            float clampedVol = (float)fmax(0.0, fmin(2.0, volume));
            atomic_store_explicit(&session.rtState->gain, clampedVol, memory_order_relaxed);
            atomic_store_explicit(&session.rtState->muted, muted ? 1 : 0, memory_order_relaxed);
            found = 1;
        }
        [gLock unlock];
        return found;
    }
}

unsigned int ar_clear_all_routes(void) {
    @autoreleasepool {
        ar_ensure_init();
        [gLock lock];
        unsigned int count = (unsigned int)gRoutes.count;
        for (ARRouteSession *session in [gRoutes allValues]) {
            [session stopAudio];
        }
        [gRoutes removeAllObjects];
        [gLock unlock];
        return count;
    }
}

int ar_open_privacy_settings(void) {
    @autoreleasepool {
        NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture"];
        if (!url) return 0;
        return [[NSWorkspace sharedWorkspace] openURL:url] ? 1 : 0;
    }
}
