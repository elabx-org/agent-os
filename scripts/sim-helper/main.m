// agentos-simhelper: streams one booted iOS simulator's screen to its parent
// (the AgentOS machine service) and sends it touches, buttons and keys.
//
//   agentos-simhelper --proto 1 --udid <UUID> --developer-dir <dir> [--screen <id>]
//   agentos-simhelper --check --developer-dir <dir> [--udid <UUID>]
//   agentos-simhelper --version
//
// It speaks the length-prefixed protocol in wire.h on stdin and stdout and
// logs to stderr. It never runs another program, opens no path it was sent,
// uses no network, writes nothing to disk but its lock, and touches only the
// device named on its command line. A closed stdin ends it at once.
#import "common.h"
#include <fcntl.h>
#include <signal.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <math.h>
#include <sys/resource.h>
#include <unistd.h>
#include <limits.h>

dispatch_queue_t gCtlQ, gCapQ, gJpgQ, gHidQ, gOutQ;

static NSString *gLastState;
static int gNotBooted;

// ---------- leaving ----------

static atomic_flag gExitOnce = ATOMIC_FLAG_INIT;

void helper_exit(int code, const char *reason, NSString *text) {
  if (atomic_flag_test_and_set(&gExitOnce)) {
    for (;;) pause();  // another thread is already on its way out
  }
  LOGI("ending (%s), exit %d", reason, code);
  input_release_for_exit();
  out_json(SIM_T_ENDED, 0, @{@"reason" : @(reason), @"text" : text ?: @""});
  out_flush(300);
  _exit(code);
}

static void start_failed_pid(const char *reason, NSArray *missing, XcodeInfo *x, NSString *text, int code, int holderPid)
    __attribute__((noreturn));
static void start_failed_pid(const char *reason, NSArray *missing, XcodeInfo *x, NSString *text, int code, int holderPid) {
  LOGW("start failed: %s: %s", reason, text.UTF8String);
  NSMutableDictionary *d = [@{
    @"proto" : @SIM_PROTO,
    @"reason" : @(reason),
    @"missing" : missing ?: @[],
    @"xcode" : x && x->build ? @{@"version" : x->version, @"build" : x->build} : (id)NSNull.null,
    @"text" : text
  } mutableCopy];
  if (holderPid > 0) d[@"holderPid"] = @(holderPid);
  out_json_now(SIM_T_START_FAILED, d);
  exit(code);
}

static void start_failed(const char *reason, NSArray *missing, XcodeInfo *x, NSString *text, int code)
    __attribute__((noreturn));
static void start_failed(const char *reason, NSArray *missing, XcodeInfo *x, NSString *text, int code) {
  start_failed_pid(reason, missing, x, text, code, 0);
}

// ---------- arguments ----------

static bool valid_udid(const char *s) {
  if (strlen(s) != 36) return false;
  for (int i = 0; i < 36; i++) {
    char c = s[i];
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (c != '-') return false;
    } else if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F'))) {
      return false;
    }
  }
  return true;
}

static bool ends_with(const char *s, const char *tail) {
  size_t a = strlen(s), b = strlen(tail);
  return a >= b && strcmp(s + a - b, tail) == 0;
}

// A screen id: 1 to 10 digits, at most 2^31 - 1.
static bool valid_screen(const char *s, long *out) {
  size_t n = strlen(s);
  if (n < 1 || n > 10) return false;
  long long v = 0;
  for (size_t i = 0; i < n; i++) {
    if (s[i] < '0' || s[i] > '9') return false;
    v = v * 10 + (s[i] - '0');
  }
  if (v > 0x7fffffffLL) return false;
  *out = (long)v;
  return true;
}

static bool valid_devdir(const char *s) {
  size_t n = strlen(s);
  if (n < 2 || n > 512 || s[0] != '/') return false;
  if (strstr(s, "/../") || strstr(s, "/./") || strstr(s, "//")) return false;
  for (const char *c = s; *c; c++)
    if ((unsigned char)*c < 0x20) return false;
  return ends_with(s, "/Contents/Developer");
}

// ---------- the device lock ----------
//
// <per-user temp dir>/agentos-simhelper-<UDID>.lock, held with flock for the
// helper's life. Its first 32 bytes are a record: "SIMH", u32 version 1,
// i32 pid, u32 finger down, f64 x, f64 y (all little-endian on Apple
// Silicon and Intel alike). Anything of the same user can write that file,
// so every field read back is checked, and the pid is only shown to people.

#define LOCK_MAGIC "SIMH"
#define LOCK_REC 32
static int gLockFd = -1;

static bool lock_read(uint8_t rec[LOCK_REC]) {
  if (gLockFd < 0) return false;
  return pread(gLockFd, rec, LOCK_REC, 0) == LOCK_REC && memcmp(rec, LOCK_MAGIC, 4) == 0 && rd32(rec + 4) == 1;
}

bool lock_read_finger(double *x, double *y) {
  uint8_t rec[LOCK_REC];
  if (!lock_read(rec) || rd32(rec + 12) != 1) return false;
  double fx, fy;
  memcpy(&fx, rec + 16, 8);
  memcpy(&fy, rec + 24, 8);
  if (!isfinite(fx) || !isfinite(fy) || fx < 0 || fx > 1 || fy < 0 || fy > 1) return false;
  *x = fx;
  *y = fy;
  return true;
}

void lock_write_finger(bool down, double x, double y) {
  if (gLockFd < 0) return;
  uint8_t f[20];
  wr32(f, down ? 1 : 0);
  memcpy(f + 4, &x, 8);
  memcpy(f + 12, &y, 8);
  if (pwrite(gLockFd, f, sizeof f, 12) != (ssize_t)sizeof f) LOGW("couldn't record the finger in the lock file");
}

static void take_lock(const char *udid) {
  char tmp[PATH_MAX], path[PATH_MAX];
  size_t n = confstr(_CS_DARWIN_USER_TEMP_DIR, tmp, sizeof tmp);
  if (n == 0 || n > sizeof tmp) start_failed("busy", nil, NULL, @"The helper couldn't find its lock folder.", SIM_EXIT_BUSY);
  snprintf(path, sizeof path, "%s%sagentos-simhelper-%s.lock", tmp, ends_with(tmp, "/") ? "" : "/", udid);
  int fd = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0600);
  if (fd < 0) start_failed("busy", nil, NULL, @"The helper couldn't open its device lock.", SIM_EXIT_BUSY);
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != getuid())
    start_failed("busy", nil, NULL, @"The helper's device lock isn't a plain file of this user.", SIM_EXIT_BUSY);
  if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
    gLockFd = fd;
    uint8_t rec[LOCK_REC];
    int pid = lock_read(rec) ? (int)rd32(rec + 8) : 0;
    gLockFd = -1;
    if (pid <= 1) pid = 0;
    start_failed_pid("busy", nil, NULL,
                     pid ? [NSString stringWithFormat:@"Something else on this Mac is using this simulator (process %d).", pid]
                         : @"Something else on this Mac is using this simulator.",
                     SIM_EXIT_BUSY, pid);
  }
  // fd stays open: the lock is held until the process ends.
  gLockFd = fd;
  uint8_t rec[LOCK_REC];
  bool had = lock_read(rec);
  uint8_t head[12];
  memcpy(head, LOCK_MAGIC, 4);
  wr32(head + 4, 1);
  wr32(head + 8, (uint32_t)getpid());
  if (pwrite(fd, head, sizeof head, 0) != (ssize_t)sizeof head) LOGW("couldn't write the lock record");
  if (!had) lock_write_finger(false, 0, 0);
}

// ---------- status ----------

#define SAMPLES 6
static double gCpuAt[SAMPLES], gCpuMs[SAMPLES], gBytes[SAMPLES];
static int gSampleI, gSampleN;

static double cpu_ms(void) {
  struct rusage r;
  getrusage(RUSAGE_SELF, &r);
  return (r.ru_utime.tv_sec + r.ru_stime.tv_sec) * 1e3 + (r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1e3;
}

static void sample(void) {
  gCpuAt[gSampleI] = mono_ms();
  gCpuMs[gSampleI] = cpu_ms();
  gBytes[gSampleI] = (double)out_bytes_written();
  gSampleI = (gSampleI + 1) % SAMPLES;
  if (gSampleN < SAMPLES) gSampleN++;
}

// Runs on gCtlQ. The capture fields are added on gCapQ, which sends the
// reply: gCtlQ never waits for gCapQ. One STATUS is answered at a time; one
// that arrives meanwhile gets a small busy error, so a flood of them costs a
// few bytes each instead of a dictionary and a block waiting on gCapQ.
static _Atomic bool gStatusBusy;

static void send_status(uint32_t id) {
  if (atomic_exchange(&gStatusBusy, true)) {
    out_error(id, SIM_E_BUSY, SIM_T_STATUS, "a status request is already being answered");
    return;
  }
  NSMutableDictionary *d = [NSMutableDictionary dictionary];
  double now = mono_ms(), cpu = cpu_ms(), bytes = (double)out_bytes_written();
  int oldest = gSampleN < SAMPLES ? 0 : gSampleI;
  double span = gSampleN ? (now - gCpuAt[oldest]) : 0;
  d[@"uptimeMs"] = @((uint64_t)now);
  d[@"outQueueBytes"] = @(out_queued_bytes());
  d[@"input"] = input_stats();
  d[@"bytesPerSecond"] = @(span > 0 ? (uint64_t)((bytes - gBytes[oldest]) * 1000.0 / span) : 0);
  d[@"cpuPercent"] = @(span > 0 ? round((cpu - gCpuMs[oldest]) / span * 1000.0) / 10.0 : 0);
  cap_status(d, ^{
    out_json(SIM_T_STATUS_OUT, id, d);
    atomic_store(&gStatusBusy, false);
  });
}

// ---------- the device poll (its own queue, results on gCtlQ) ----------
//
// Asking CoreSimulator could block while a device shuts down, so the poll
// runs on its own queue. A poll stuck for 5 s while the screen is gone counts
// as the device going away.

static dispatch_queue_t gDevQ;
static _Atomic double gPollStarted;  // 0 when no poll is running

static void poll_result(NSString *s) {
  if (gLastState && ![s isEqualToString:gLastState]) {
    LOGI("device state %s", s.UTF8String);
    out_json(SIM_T_EVENT, 0, @{@"event" : @"device", @"state" : s});
  }
  gLastState = s;
  if ([s isEqualToString:@"Booted"]) {
    gNotBooted = 0;
  } else if (++gNotBooted >= 2) {
    helper_exit(SIM_EXIT_DEVICE, "device_shutdown", @"The simulator was shut down.");
  }
}

static void poll_device(void) {
  double started = atomic_load(&gPollStarted);
  if (started > 0) {
    if (mono_ms() - started > 5000 && cap_no_surface())
      helper_exit(SIM_EXIT_DEVICE, "device_shutdown", @"The simulator stopped answering and its screen is gone.");
    return;
  }
  atomic_store(&gPollStarted, mono_ms());
  dispatch_async(gDevQ, ^{
    NSString *s = dev_state();
    atomic_store(&gPollStarted, 0);
    dispatch_async(gCtlQ, ^{ poll_result(s); });
  });
}

void device_poll_now(void) {
  dispatch_async(gCtlQ, ^{ poll_device(); });
}

// gCtlQ's heartbeat, read by the watchdog on its own queue.
static _Atomic double gCtlBeat;

static void every_second(void) {
  atomic_store(&gCtlBeat, mono_ms());
  poll_device();
  out_check_stall();
  input_tick();
  cap_poll();
  sample();
}

// ---------- the watchdog (its own queue) ----------
//
// Nothing else runs on this queue, so a parent that is gone, or a gCtlQ
// that stopped turning (which would also stop it reading stdin), still ends
// the helper.

#define CTL_STUCK_MS 10000
static dispatch_queue_t gLifeQ;

static void watchdog(void) {
  if (getppid() == 1) helper_exit(SIM_EXIT_OK, "stdin_closed", @"The parent is gone.");
  double beat = atomic_load(&gCtlBeat);
  if (beat > 0 && mono_ms() - beat > CTL_STUCK_MS) {
    LOGE("the control queue hasn't turned for %.0f ms", mono_ms() - beat);
    helper_exit(SIM_EXIT_INTERNAL, "internal", @"The helper stopped responding.");
  }
}

// ---------- messages (gCtlQ) ----------

static bool check_config(const uint8_t *b, SimConfig *c, uint32_t id) {
#define BAD(field, ...)                                                    \
  do {                                                                     \
    out_error(id, SIM_E_BAD_VALUE, SIM_T_CONFIG, field ": " __VA_ARGS__); \
    return false;                                                          \
  } while (0)
  c->maxLongSide = rd16(b);
  if (c->maxLongSide && (c->maxLongSide < SIM_LONG_SIDE_MIN || c->maxLongSide > SIM_LONG_SIDE_MAX))
    BAD("maxLongSide", "0 or %d..%d", SIM_LONG_SIDE_MIN, SIM_LONG_SIDE_MAX);
  if (b[2] > 1) BAD("h264On", "0 or 1");
  c->h264 = b[2];
  c->maxFps = b[3];
  if (c->maxFps < 1 || c->maxFps > SIM_FPS_MAX) BAD("maxFps", "1..%d", SIM_FPS_MAX);
  c->bitrate = rd32(b + 4);
  if (c->bitrate < SIM_BITRATE_MIN || c->bitrate > SIM_BITRATE_MAX) BAD("bitrate", "%d..%d", SIM_BITRATE_MIN, SIM_BITRATE_MAX);
  c->window = b[8];
  if (c->window < 1 || c->window > SIM_WINDOW_MAX) BAD("window", "1..%d", SIM_WINDOW_MAX);
  c->encoder = b[9];
  if (c->encoder > SIM_ENCODER_MAX) BAD("encoder", "0..%d", SIM_ENCODER_MAX);
  c->refine = b[10];
  if (c->refine > SIM_REFINE_MAX) BAD("refine", "0..%d", SIM_REFINE_MAX);
  if (b[11] > 1) BAD("forceKey", "0 or 1");
  c->forceKey = b[11];
  c->keyIntervalS = rd16(b + 12);
  if (c->keyIntervalS > SIM_KEY_INTERVAL_MAX) BAD("keyIntervalS", "0..%d", SIM_KEY_INTERVAL_MAX);
  if (b[14] > 1) BAD("jpegOn", "0 or 1");
  c->jpeg = b[14];
  c->jpegFps = b[15];
  if (c->jpegFps < 1 || c->jpegFps > SIM_JPEG_FPS_MAX) BAD("jpegFps", "1..%d", SIM_JPEG_FPS_MAX);
  c->jpegLongSide = rd16(b + 16);
  if (c->jpegLongSide && (c->jpegLongSide < SIM_LONG_SIDE_MIN || c->jpegLongSide > SIM_LONG_SIDE_MAX))
    BAD("jpegLongSide", "0 or %d..%d", SIM_LONG_SIDE_MIN, SIM_LONG_SIDE_MAX);
  c->jpegQuality = b[18];
  if (c->jpegQuality < SIM_JPEG_QUALITY_MIN || c->jpegQuality > SIM_JPEG_QUALITY_MAX)
    BAD("jpegQuality", "%d..%d", SIM_JPEG_QUALITY_MIN, SIM_JPEG_QUALITY_MAX);
  c->jpegWindow = b[19];
  if (c->jpegWindow < 1 || c->jpegWindow > SIM_JPEG_WINDOW_MAX) BAD("jpegWindow", "1..%d", SIM_JPEG_WINDOW_MAX);
  if (rd32(b + 20)) BAD("reserved", "must be 0");
  return true;
#undef BAD
}

static void on_frame(uint8_t type, uint8_t flags, uint16_t reserved, uint32_t id, const uint8_t *b, uint32_t n) {
  if (flags || reserved) {
    out_error(id, SIM_E_BAD_FRAME, type, "flags and reserved must be 0");
    return;
  }
  int len = -1;           // exact body length; -2 means TEXT's range
  int idRule = 1;         // 1 needs an id, 0 must be 0, 2 either
  switch (type) {
    case SIM_T_CONFIG: len = SIM_BODY_CONFIG; break;
    case SIM_T_KEYFRAME: len = 0; break;
    case SIM_T_ACK: len = SIM_BODY_ACK; idRule = 0; break;
    case SIM_T_STILL: len = SIM_BODY_STILL; break;
    case SIM_T_STATUS: len = 0; break;
    case SIM_T_BYE: len = 0; idRule = 2; break;
    case SIM_T_TOUCH: len = SIM_BODY_TOUCH; idRule = 2; break;
    case SIM_T_SWIPE: len = SIM_BODY_SWIPE; break;
    case SIM_T_BUTTON: len = SIM_BODY_BUTTON; break;
    case SIM_T_HIDKEY: len = SIM_BODY_HIDKEY; break;
    case SIM_T_TEXT: len = -2; break;
    case SIM_T_INPUT_CANCEL: len = 0; break;
    default:
      out_error(id, SIM_E_UNKNOWN_TYPE, type, "unknown message type 0x%02x", type);
      return;
  }
  if (len == -2 ? (n < 1 || n > SIM_TEXT_MAX_BYTES) : n != (uint32_t)len) {
    if (len == -2) out_error(id, SIM_E_BAD_FRAME, type, "text must be 1..%d bytes", SIM_TEXT_MAX_BYTES);
    else out_error(id, SIM_E_BAD_FRAME, type, "message 0x%02x needs a body of %d bytes, not %u", type, len, n);
    return;
  }
  if (idRule == 1 && id == 0) {
    out_error(0, SIM_E_BAD_FRAME, type, "message 0x%02x needs an id", type);
    return;
  }
  if (idRule == 0 && id != 0) {
    out_error(id, SIM_E_BAD_FRAME, type, "message 0x%02x takes id 0", type);
    return;
  }
  switch (type) {
    case SIM_T_CONFIG: {
      SimConfig c;
      if (check_config(b, &c, id)) cap_configure(c, id);
      return;
    }
    case SIM_T_KEYFRAME: cap_keyframe(id); return;
    case SIM_T_ACK:
      if ((b[0] != SIM_STREAM_H264 && b[0] != SIM_STREAM_JPEG) || b[1] || b[2] || b[3]) {
        out_error(0, SIM_E_BAD_VALUE, type, "stream must be 1 or 2, reserved 0");
        return;
      }
      cap_ack(b[0], rd32(b + 4));
      return;
    case SIM_T_STILL: {
      uint8_t fmt = b[0], q = b[1];
      uint16_t side = rd16(b + 2);
      if (fmt != SIM_STILL_PNG && fmt != SIM_STILL_JPEG) {
        out_error(id, SIM_E_BAD_VALUE, type, "format must be 1 (png) or 2 (jpeg)");
        return;
      }
      if (fmt == SIM_STILL_PNG ? q != 0 : (q < SIM_JPEG_QUALITY_MIN || q > SIM_STILL_QUALITY_MAX)) {
        out_error(id, SIM_E_BAD_VALUE, type, "quality must be 0 for png, %d..%d for jpeg", SIM_JPEG_QUALITY_MIN,
                  SIM_STILL_QUALITY_MAX);
        return;
      }
      if (side && (side < SIM_LONG_SIDE_MIN || side > SIM_LONG_SIDE_MAX)) {
        out_error(id, SIM_E_BAD_VALUE, type, "longSide must be 0 or %d..%d", SIM_LONG_SIDE_MIN, SIM_LONG_SIDE_MAX);
        return;
      }
      cap_still(id, fmt, q, side);
      return;
    }
    case SIM_T_STATUS: send_status(id); return;
    case SIM_T_BYE: helper_exit(SIM_EXIT_OK, "bye", @"The parent said goodbye.");
    default: input_handle(type, id, b, n); return;
  }
}

// ---------- start ----------

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  clock_init();
  @autoreleasepool {
    const char *udid = NULL, *dev = NULL, *proto = NULL, *screen = NULL;
    bool check = false, bad = false;
    if (argc == 2 && strcmp(argv[1], "--version") == 0) {
      printf("agentos-simhelper %s %s\n", SIMHELPER_VERSION, SIMHELPER_SOURCE);
      return 0;
    }
    for (int i = 1; i < argc && !bad; i++) {
      const char *a = argv[i];
      const char **slot = NULL;
      if (strcmp(a, "--check") == 0) {
        if (check) bad = true;
        check = true;
        continue;
      }
      if (strcmp(a, "--udid") == 0) slot = &udid;
      else if (strcmp(a, "--developer-dir") == 0) slot = &dev;
      else if (strcmp(a, "--proto") == 0) slot = &proto;
      else if (strcmp(a, "--screen") == 0) slot = &screen;
      if (!slot || *slot || i + 1 >= argc) {
        bad = true;
        break;
      }
      *slot = argv[++i];
    }
    long want = -1;
    if (screen && !valid_screen(screen, &want)) bad = true;
    if (bad || !dev || (!check && !udid) || (udid && !valid_udid(udid)) || !valid_devdir(dev))
      start_failed("bad_args", nil, NULL, @"The helper was started with arguments it doesn't accept.", SIM_EXIT_BAD_ARGS);
    if (check ? (proto && strcmp(proto, "1") != 0) : (!proto || strcmp(proto, "1") != 0))
      start_failed("proto", nil, NULL, @"The helper speaks protocol 1 only.", SIM_EXIT_BAD_ARGS);
    slog_init(udid);

    gCtlQ = dispatch_queue_create("simhelper.ctl", DISPATCH_QUEUE_SERIAL);
    gDevQ = dispatch_queue_create("simhelper.dev", DISPATCH_QUEUE_SERIAL);
    gCapQ = dispatch_queue_create("simhelper.cap", DISPATCH_QUEUE_SERIAL);
    gJpgQ = dispatch_queue_create("simhelper.jpg", DISPATCH_QUEUE_SERIAL);
    gHidQ = dispatch_queue_create("simhelper.hid",
                                  dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    gOutQ = dispatch_queue_create("simhelper.out", DISPATCH_QUEUE_SERIAL);

    if (!check) take_lock(udid);

    NSMutableArray<NSString *> *missing = [NSMutableArray array];
    XcodeInfo xcode = {nil, nil};
    NSString *checkKind = @"shape";
    NSArray<NSString *> *buttons = @[];
    if (!dev_selfcheck(@(dev), missing, &xcode, &checkKind, &buttons)) {
      NSString *list = [missing componentsJoinedByString:@", "];
      start_failed("unsupported", missing, &xcode,
                   [NSString stringWithFormat:@"This Xcode (%@) has changed what the live picture needs: %@.", xcode.version, list],
                   SIM_EXIT_UNSUPPORTED);
    }
    LOGI("Xcode %s (%s), check %s", xcode.version.UTF8String, xcode.build.UTF8String, checkKind.UTF8String);

    id deviceInfo = NSNull.null, surfaceInfo = NSNull.null;
    if (udid) {
      const char *reason = "no_device";
      NSString *state = nil;
      int r = dev_find(@(udid), &reason, &state);
      if (r)
        start_failed(reason, nil, &xcode,
                     strcmp(reason, "not_booted") == 0
                         ? [NSString stringWithFormat:@"The simulator isn't running (it is %@).", state.lowercaseString ?: @"off"]
                         : @"There is no simulator with that ID on this Mac.",
                     r);
      NSString *what = nil;
      r = dev_find_screen(want, &reason, &what);
      if (r)
        start_failed(reason, what ? @[ what ] : nil, &xcode,
                     what ? [NSString stringWithFormat:@"This Xcode has changed what the live picture needs: %@.", what]
                          : @"The simulator has no screen the helper can read.",
                     r);
      NSString *hidErr = nil;
      if (!input_init(buttons, &hidErr)) {
        LOGE("touch connection: %s", hidErr.UTF8String ?: "?");
        start_failed("unsupported", @[ @"the touch connection" ], &xcode,
                     @"This Xcode has changed what the live picture needs: the touch connection.", SIM_EXIT_UNSUPPORTED);
      }
      // Poses only for a device with two screens (a foldable)
      for (NSString *b in input_extra_buttons())
        if (dev_screen_count() > 1 || ![b hasPrefix:@"pose-"]) buttons = [buttons arrayByAddingObject:b];
      deviceInfo = dev_hello_device();
      IOSurfaceRef s = dev_copy_surface();
      if (s) {
        surfaceInfo = @{
          @"width" : @(IOSurfaceGetWidth(s)),
          @"height" : @(IOSurfaceGetHeight(s)),
          @"format" : @"BGRA",
          @"scale" : dev_scale()
        };
        CFRelease(s);
      }
      gLastState = state;
    }

    NSDictionary *hello = @{
      @"proto" : @SIM_PROTO,
      @"helper" : @SIMHELPER_VERSION,
      @"source" : @SIMHELPER_SOURCE,
      @"xcode" : @{@"version" : xcode.version, @"build" : xcode.build},
      @"check" : checkKind,
      @"device" : deviceInfo,
      @"surface" : surfaceInfo,
      @"encoders" : @{@"h264" : cap_h264_encoders(), @"jpeg" : @YES},
      @"input" : @{
        @"touch" : @YES,
        @"touch2" : @NO,
        @"swipe" : @YES,
        @"keys" : @YES,
        @"text" : @YES,
        @"buttons" : buttons,
        @"rotate" : @NO
      },
      @"limits" : @{@"maxIn" : @SIM_MAX_IN_BODY, @"maxOut" : @SIM_MAX_OUT_BODY, @"inputPerSecond" : @SIM_INPUT_PER_SECOND}
    };
    out_json_now(SIM_T_HELLO, hello);
    if (check) return 0;

    out_init();
    cap_init();
    sample();
    in_start(^(uint8_t type, uint8_t flags, uint16_t reserved, uint32_t id, const uint8_t *body, uint32_t len) {
      on_frame(type, flags, reserved, id, body, len);
    });
    // Kept in a global: under ARC a local source is released at the end of
    // this block and the timer stops.
    static dispatch_source_t t;
    t = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, gCtlQ);
    dispatch_source_set_timer(t, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), NSEC_PER_SEC, 100 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(t, ^{ every_second(); });
    dispatch_resume(t);
    atomic_store(&gCtlBeat, mono_ms());
    static dispatch_source_t w;
    gLifeQ = dispatch_queue_create("simhelper.life", DISPATCH_QUEUE_SERIAL);
    w = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, gLifeQ);
    dispatch_source_set_timer(w, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), NSEC_PER_SEC, 100 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(w, ^{ watchdog(); });
    dispatch_resume(w);
    LOGI("ready: %s", [deviceInfo isKindOfClass:NSDictionary.class] ? [deviceInfo[@"name"] UTF8String] : "?");
  }
  // The main run loop serves the main queue too, and anything in the
  // private frameworks that expects a run loop.
  for (;;) CFRunLoopRun();
}
