// CoreSimulator and SimulatorKit, loaded at run time: the self-check, the one
// device this helper may touch, and its screen.
//
// Only two frameworks and Xcode's version.plist are ever opened. Every call
// into private API is wrapped in @try, so a changed Xcode gives a plain
// "unsupported" answer instead of a crash.
#import "common.h"
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <malloc/malloc.h>
#include <setjmp.h>
#include <signal.h>

static NSString *gDevDir;
static id gDevice;
static id gScreen;
static int gScreenCount;  // screens with a picture, from the last lookup

#define SEL_(s) sel_registerName(s)
static inline id msg0(id o, const char *s) { return ((id(*)(id, SEL))objc_msgSend)(o, SEL_(s)); }

// ---------- message shapes, measured per Xcode build ----------
// The bytes each Indigo message must have, measured on Xcode 27.2 (27B52) in
// the spike (out08.txt). A known build must match; an unknown build is
// accepted when the same checks pass. buttons: the ones verified on a booted
// device with that build.
typedef struct {
  const char *build;
  const char *buttons;
} Shape;
static const Shape SHAPES[] = {
    {"27B52", "home,lock"},  // side and siri changed nothing on 27B52; siri may upset SpringBoard
};

typedef void *(*ButtonFn)(int source, int direction, int target);
typedef void *(*MouseFn)(CGPoint *pt, CGPoint *pt2, int target, long type, unsigned long button, double w, double h);
typedef void *(*KeyFn)(int usage, int direction);

static uint32_t u32at(const void *m, size_t off) { return rd32((const uint8_t *)m + off); }

static bool shape_button(void) {
  ButtonFn f = (ButtonFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForButton");
  if (!f) return false;
  void *m = f(0, 1, 0x33);
  if (!m) return false;
  bool ok = malloc_size(m) >= 192 && u32at(m, 0x18) == 0xA0 && u32at(m, 0x34) == 1 && u32at(m, 0x38) == 0x33;
  free(m);
  return ok;
}

static bool shape_key(void) {
  KeyFn f = (KeyFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForKeyboardArbitrary");
  if (!f) return false;
  void *m = f(4, 1);
  if (!m) return false;
  bool ok = malloc_size(m) >= 192 && u32at(m, 0x30) == 0x2710 && u32at(m, 0x34) == 1 && u32at(m, 0x38) == 0x64 &&
            u32at(m, 0x3C) == 4;
  free(m);
  return ok;
}

static bool shape_touch(void) {
  MouseFn f = (MouseFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForMouseNSEvent");
  if (!f) return false;
#if defined(SIMHELPER_TEST_FAULT) && SIMHELPER_TEST_FAULT == 1
  f = (MouseFn)(uintptr_t)8;  // Mac-side test builds only: a call that crashes
#endif
  CGPoint p = {0.25, 0.75};
  void *m = f(&p, NULL, 0x32, 1, 0, 1.0, 1.0);
  if (!m) return false;
  bool ok = malloc_size(m) >= 384 && u32at(m, 0x6C) == 0x32;
  free(m);
  return ok;
}

// The three message functions are called through fixed C types. On an
// Xcode where one of them changed, the call can crash: each shape check runs
// with a guard that turns a crash into "missing" instead. The helper then
// only reports unsupported and exits, so nothing runs on in a damaged state.
static sigjmp_buf gShapeJmp;
static volatile sig_atomic_t gShapeGuarded;

static void shape_fault(int sig) {
  if (gShapeGuarded) siglongjmp(gShapeJmp, sig);
  signal(sig, SIG_DFL);
  raise(sig);
}

static bool guarded(bool (*fn)(void), bool *crashed) {
  static const int sigs[] = {SIGSEGV, SIGBUS, SIGILL, SIGTRAP, SIGFPE};
  struct sigaction sa, old[5];
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = shape_fault;
  sigemptyset(&sa.sa_mask);
  for (int i = 0; i < 5; i++) sigaction(sigs[i], &sa, &old[i]);
  volatile bool ok = false;
  if (sigsetjmp(gShapeJmp, 1) == 0) {
    gShapeGuarded = 1;
    ok = fn();
  } else {
    *crashed = true;
    ok = false;
  }
  gShapeGuarded = 0;
  for (int i = 0; i < 5; i++) sigaction(sigs[i], &old[i], NULL);
  return ok;
}

// ---------- self-check ----------

static bool has_class_method(NSString *cls, const char *sel) {
  Class c = NSClassFromString(cls);
  return c && [c respondsToSelector:SEL_(sel)];
}

static bool has_method(NSString *cls, const char *sel) {
  Class c = NSClassFromString(cls);
  return c && [c instancesRespondToSelector:SEL_(sel)];
}

static bool protocol_has(Protocol *p, const char *sel) {
  for (int req = 1; req >= 0; req--) {
    struct objc_method_description d = protocol_getMethodDescription(p, SEL_(sel), req, YES);
    if (d.name) return true;
  }
  return false;
}

bool dev_selfcheck(NSString *developerDir, NSMutableArray<NSString *> *missing, XcodeInfo *xcode, NSString **check,
                   NSArray<NSString *> **buttons) {
  gDevDir = developerDir;
  NSString *contents = [developerDir stringByDeletingLastPathComponent];
  NSDictionary *v = [NSDictionary dictionaryWithContentsOfFile:[contents stringByAppendingPathComponent:@"version.plist"]];
  id ver = v[@"CFBundleShortVersionString"], build = v[@"ProductBuildVersion"];
  xcode->version = [ver isKindOfClass:NSString.class] ? ver : @"unknown";
  xcode->build = [build isKindOfClass:NSString.class] ? build : @"unknown";
  *check = @"shape";
  *buttons = @[ @"home" ];

  if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW | RTLD_LOCAL)) {
    LOGW("CoreSimulator didn't load: %s", dlerror());
    [missing addObject:@"CoreSimulator"];
  }
  NSString *sk = [contents stringByAppendingPathComponent:@"SharedFrameworks/SimulatorKit.framework/SimulatorKit"];
  if (!dlopen(sk.fileSystemRepresentation, RTLD_NOW | RTLD_GLOBAL)) {
    LOGW("SimulatorKit didn't load: %s", dlerror());
    [missing addObject:@"SimulatorKit"];
  }
  if (missing.count) return false;

  @try {
    if (!has_class_method(@"SimServiceContext", "sharedServiceContextForDeveloperDir:error:") ||
        !has_method(@"SimServiceContext", "defaultDeviceSetWithError:"))
      [missing addObject:@"the simulator service"];
    if (!has_method(@"SimDeviceSet", "devices")) [missing addObject:@"the device list"];
    static const char *const deviceSels[] = {"UDID", "name", "stateString", "io"};
    for (size_t i = 0; i < 4; i++) {
      if (!has_method(@"SimDevice", deviceSels[i]))
        [missing addObject:[NSString stringWithFormat:@"the device's %s", deviceSels[i]]];
    }
    Protocol *surf = NSProtocolFromString(@"SimDisplayIOSurfaceRenderable");
    if (!surf || !protocol_has(surf, "framebufferSurface") ||
        !protocol_has(surf, "registerCallbackWithUUID:ioSurfacesChangeCallback:") ||
        !protocol_has(surf, "unregisterIOSurfacesChangeCallbackWithUUID:"))
      [missing addObject:@"the screen surface"];
    Protocol *rend = NSProtocolFromString(@"SimDisplayRenderable");
    if (!rend || !protocol_has(rend, "registerCallbackWithUUID:damageRectanglesCallback:") ||
        !protocol_has(rend, "unregisterDamageRectanglesCallbackWithUUID:"))
      [missing addObject:@"the screen's change callback"];
    // The screen list: SimDevice -io gives a SimDeviceIOProtocol whose
    // -ioPorts are SimDeviceIOPortInterface, each with a -descriptor.
    Protocol *io = NSProtocolFromString(@"SimDeviceIOProtocol");
    Protocol *port = NSProtocolFromString(@"SimDeviceIOPortInterface");
    if (!io || !protocol_has(io, "ioPorts") || !port || !protocol_has(port, "descriptor"))
      [missing addObject:@"the screen list"];
    // Which screen is the main one; without it the largest is taken.
    Protocol *pd = NSProtocolFromString(@"SimDeviceIOPortDescriptorInterface");
    Protocol *ds = NSProtocolFromString(@"SimDisplayDescriptorState");
    if (!pd || !protocol_has(pd, "state") || !ds || !protocol_has(ds, "displayClass"))
      LOGW("the screen descriptor's state isn't there; the largest screen is used");
    if (!has_method(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient", "initWithDevice:error:") ||
        !has_method(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient", "sendWithMessage:freeWhenDone:completionQueue:completion:"))
      [missing addObject:@"the touch connection"];
  } @catch (NSException *e) {
    LOGE("self-check raised %s", e.reason.UTF8String);
    [missing addObject:@"the simulator classes"];
  }
  bool crashed = false;
  if (!dlsym(RTLD_DEFAULT, "IndigoHIDMessageForMouseNSEvent") || !guarded(shape_touch, &crashed))
    [missing addObject:@"the touch message format"];
  if (!crashed && (!dlsym(RTLD_DEFAULT, "IndigoHIDMessageForButton") || !guarded(shape_button, &crashed)))
    [missing addObject:@"the button message format"];
  if (!crashed && (!dlsym(RTLD_DEFAULT, "IndigoHIDMessageForKeyboardArbitrary") || !guarded(shape_key, &crashed)))
    [missing addObject:@"the key message format"];
  if (crashed) LOGE("a message format check crashed");
  if (missing.count) return false;

  for (size_t i = 0; i < sizeof SHAPES / sizeof SHAPES[0]; i++) {
    if ([xcode->build isEqualToString:@(SHAPES[i].build)]) {
      *check = @"known";
      *buttons = [@(SHAPES[i].buttons) componentsSeparatedByString:@","];
    }
  }
#ifdef SIMHELPER_VERIFY_BUTTONS
  // Mac-side test builds only: offer every button so each can be verified.
  *buttons = @[ @"home", @"lock", @"side", @"siri" ];
#endif
  return true;
}

// ---------- the device ----------

int dev_find(NSString *udid, const char **reason, NSString **state) {
  @try {
    NSError *err = nil;
    id ctx = ((id(*)(id, SEL, id, NSError **))objc_msgSend)(NSClassFromString(@"SimServiceContext"),
                                                           SEL_("sharedServiceContextForDeveloperDir:error:"), gDevDir, &err);
    if (!ctx) {
      LOGE("no simulator service: %s", err.localizedDescription.UTF8String);
      *reason = "no_device";
      return SIM_EXIT_DEVICE;
    }
    id set = ((id(*)(id, SEL, NSError **))objc_msgSend)(ctx, SEL_("defaultDeviceSetWithError:"), &err);
    for (id d in msg0(set, "devices")) {
      NSUUID *u = msg0(d, "UDID");
      if ([u isKindOfClass:NSUUID.class] && [u.UUIDString caseInsensitiveCompare:udid] == NSOrderedSame) {
        gDevice = d;
        break;
      }
    }
    if (!gDevice) {
      *reason = "no_device";
      return SIM_EXIT_DEVICE;
    }
    *state = dev_state();
    if (![*state isEqualToString:@"Booted"]) {
      *reason = "not_booted";
      return SIM_EXIT_DEVICE;
    }
    return 0;
  } @catch (NSException *e) {
    LOGE("device lookup raised %s", e.reason.UTF8String);
    *reason = "no_device";
    return SIM_EXIT_DEVICE;
  }
}

id dev_device(void) { return gDevice; }
id dev_screen(void) { return gScreen; }
int dev_screen_count(void) { return gScreenCount; }
NSString *dev_developer_dir(void) { return gDevDir; }

NSString *dev_state(void) {
  @try {
    id s = msg0(gDevice, "stateString");
    return [s isKindOfClass:NSString.class] ? s : @"Unknown";
  } @catch (NSException *e) {
    return @"Unknown";
  }
}

static bool is_surface(id o) { return o && CFGetTypeID((__bridge CFTypeRef)o) == IOSurfaceGetTypeID(); }

#if defined(SIMHELPER_TEST_FAULT) && SIMHELPER_TEST_FAULT == 2
#define IO_PORTS "ioPortsRenamedForTest"  // Mac-side test builds only: a renamed selector
#else
#define IO_PORTS "ioPorts"
#endif

// A screen's id (what devicectl calls displayId), or -1 when it doesn't say.
// The getter's name and type aren't public: each likely name is asked for
// and its return type read from the method signature.
static long screen_id_try(id o) {
  for (NSString *k in @[ @"displayID", @"displayId", @"screenID", @"screenId" ]) {
    SEL s = NSSelectorFromString(k);
    if (![o respondsToSelector:s]) continue;
    NSMethodSignature *sig = [o methodSignatureForSelector:s];
    if (!sig || sig.numberOfArguments != 2) continue;
    long v = -1;
    switch (sig.methodReturnType[0]) {
      case 'C': v = ((unsigned char (*)(id, SEL))objc_msgSend)(o, s); break;
      case 'S': v = ((unsigned short (*)(id, SEL))objc_msgSend)(o, s); break;
      case 's': v = ((short (*)(id, SEL))objc_msgSend)(o, s); break;
      case 'I': v = (long)((unsigned int (*)(id, SEL))objc_msgSend)(o, s); break;
      case 'i': v = ((int (*)(id, SEL))objc_msgSend)(o, s); break;
      case 'L':
      case 'Q': {
        unsigned long long u = ((unsigned long long (*)(id, SEL))objc_msgSend)(o, s);
        v = u > 0x7fffffffULL ? -1 : (long)u;
        break;
      }
      case 'l':
      case 'q': v = (long)((long long (*)(id, SEL))objc_msgSend)(o, s); break;
      case '@': {
        id n = ((id(*)(id, SEL))objc_msgSend)(o, s);
        if ([n isKindOfClass:NSNumber.class]) v = [n longValue];
        break;
      }
      default: break;
    }
    if (v >= 0 && v <= 0x7fffffffL) return v;
  }
  return -1;
}

// Never raises: a screen that can't say its id is just unnumbered.
static long screen_id_of(id o) {
  if (!o) return -1;
  @try {
    return screen_id_try(o);
  } @catch (NSException *e) {
    return -1;
  }
}

// 0 when a screen was found: the one numbered want when there is one (want
// >= 0), else the main one, largest first. A screen list that doesn't
// answer the way the self-check expects is "unsupported" (this Xcode
// changed it), never "no screen" or "shut down".
int dev_find_screen(long want, const char **reason, NSString **missing) {
  @try {
    Protocol *pr = NSProtocolFromString(@"SimDisplayIOSurfaceRenderable");
    id best = nil, wanted = nil;
    size_t bestArea = 0;
    bool bestMain = false;
    gScreenCount = 0;
    id io = msg0(gDevice, "io");
    id ports = msg0(io, IO_PORTS);
    if (ports && ![ports conformsToProtocol:@protocol(NSFastEnumeration)]) {
      *reason = "unsupported";
      *missing = @"the screen list";
      return SIM_EXIT_UNSUPPORTED;
    }
    for (id port in ports) {
      if (![port respondsToSelector:SEL_("descriptor")]) continue;
      id desc = msg0(port, "descriptor");
      if (!desc || ![desc conformsToProtocol:pr]) continue;
      // Only the plain framebuffer: a descriptor that has only the masked
      // surface is skipped.
      if (![desc respondsToSelector:SEL_("framebufferSurface")]) continue;
      id surf = msg0(desc, "framebufferSurface");
      if (!surf) continue;
      if (!is_surface(surf)) {
        *reason = "unsupported";
        *missing = @"the screen surface";
        return SIM_EXIT_UNSUPPORTED;
      }
      IOSurfaceRef s = (__bridge IOSurfaceRef)surf;
      size_t area = IOSurfaceGetWidth(s) * IOSurfaceGetHeight(s);
      bool isMain = false;
      id st = [desc respondsToSelector:SEL_("state")] ? msg0(desc, "state") : nil;
      if (st && [st respondsToSelector:SEL_("displayClass")])
        isMain = ((unsigned short (*)(id, SEL))objc_msgSend)(st, SEL_("displayClass")) == 0;
      // The number devicectl calls displayId is screenProperties.screenID.
      long sid = [desc respondsToSelector:SEL_("screenProperties")] ? screen_id_of(msg0(desc, "screenProperties")) : -1;
      if (sid < 0) sid = screen_id_of(st);
      if (sid < 0) sid = screen_id_of(desc);
      gScreenCount++;
      LOGI("screen %ld: %zux%zu%s", sid, IOSurfaceGetWidth(s), IOSurfaceGetHeight(s), isMain ? " main" : "");
      if (want >= 0 && sid == want && !wanted) wanted = desc;
      if (!best || (isMain && !bestMain) || (isMain == bestMain && area > bestArea)) {
        best = desc;
        bestArea = area;
        bestMain = isMain;
      }
    }
    if (!best) {
      *reason = "no_screen";
      return SIM_EXIT_DEVICE;
    }
    if (want >= 0 && !wanted) LOGW("no screen %ld; the usual one is used", want);
    gScreen = wanted ?: best;
    IOSurfaceRef s = dev_copy_surface();
    if (s) {
      OSType f = IOSurfaceGetPixelFormat(s);
      CFRelease(s);
      if (f != kCVPixelFormatType_32BGRA) {
        *reason = "unsupported";
        *missing = @"the screen's pixel format";
        return SIM_EXIT_UNSUPPORTED;
      }
    }
    return 0;
  } @catch (NSException *e) {
    LOGE("screen lookup raised %s", e.reason.UTF8String);
    *reason = "unsupported";
    *missing = @"the screen list";
    return SIM_EXIT_UNSUPPORTED;
  }
}

IOSurfaceRef dev_copy_surface(void) {
  @try {
    id s = msg0(gScreen, "framebufferSurface");
    if (!s) return NULL;
    if (!is_surface(s)) {
      LOGE("the screen's framebuffer isn't a surface");
      return NULL;
    }
    return (IOSurfaceRef)CFRetain((__bridge CFTypeRef)s);
  } @catch (NSException *e) {
    LOGE("reading the screen raised %s", e.reason.UTF8String);
    return NULL;
  }
}

static id name_of(id o) {
  @try {
    if (o && [o respondsToSelector:SEL_("name")]) {
      id n = msg0(o, "name");
      if ([n isKindOfClass:NSString.class]) return n;
    }
  } @catch (NSException *e) {
  }
  return NSNull.null;
}

NSDictionary *dev_hello_device(void) {
  NSUUID *u = msg0(gDevice, "UDID");
  id runtime = NSNull.null, type = NSNull.null;
  @try {
    if ([gDevice respondsToSelector:SEL_("runtime")]) runtime = name_of(msg0(gDevice, "runtime"));
    if ([gDevice respondsToSelector:SEL_("deviceType")]) type = name_of(msg0(gDevice, "deviceType"));
  } @catch (NSException *e) {
  }
  return @{
    @"udid" : u.UUIDString ?: @"",
    @"name" : name_of(gDevice) == NSNull.null ? @"" : name_of(gDevice),
    @"runtime" : runtime,
    @"deviceType" : type
  };
}

id dev_scale(void) {
  @try {
    if (![gDevice respondsToSelector:SEL_("deviceType")]) return NSNull.null;
    id t = msg0(gDevice, "deviceType");
    SEL s = SEL_("mainScreenScale");
    if (!t || ![t respondsToSelector:s]) return NSNull.null;
    const char *rt = [t methodSignatureForSelector:s].methodReturnType;
    double v = 0;
    if (rt[0] == 'f') v = ((float (*)(id, SEL))objc_msgSend)(t, s);
    else if (rt[0] == 'd') v = ((double (*)(id, SEL))objc_msgSend)(t, s);
    else return NSNull.null;
    return v > 0 && v < 16 ? @(v) : NSNull.null;
  } @catch (NSException *e) {
    return NSNull.null;
  }
}

bool dev_register(NSUUID *uuid, void (^damage)(void), void (^surfaces)(void)) {
  @try {
    ((void (*)(id, SEL, id, id))objc_msgSend)(gScreen, SEL_("registerCallbackWithUUID:damageRectanglesCallback:"), uuid,
                                              ^(id rects) { damage(); });
    ((void (*)(id, SEL, id, id))objc_msgSend)(gScreen, SEL_("registerCallbackWithUUID:ioSurfacesChangeCallback:"), uuid,
                                              ^(id s) { surfaces(); });
    return true;
  } @catch (NSException *e) {
    LOGE("registering for screen changes raised %s", e.reason.UTF8String);
    return false;
  }
}

void dev_unregister(NSUUID *uuid) {
  @try {
    ((void (*)(id, SEL, id))objc_msgSend)(gScreen, SEL_("unregisterDamageRectanglesCallbackWithUUID:"), uuid);
    ((void (*)(id, SEL, id))objc_msgSend)(gScreen, SEL_("unregisterIOSurfacesChangeCallbackWithUUID:"), uuid);
  } @catch (NSException *e) {
    LOGE("unregistering raised %s", e.reason.UTF8String);
  }
}
