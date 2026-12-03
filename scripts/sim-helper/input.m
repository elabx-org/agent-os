// Input in: touch, swipe, buttons, keys and text, through SimulatorKit's HID
// client (no Accessibility, no CGEvent).
//
// Newer simulator systems (the iPhone Duo's) switch that route off. For
// those, a small program run inside the simulator (inject.c) hands the same
// touches, buttons and keys to the simulator's own input services.
//
// Messages are checked on gCtlQ and run in order on gHidQ, where each HID
// message waits for its completion (2 s). Indigo refuses drags closer than
// about 16 ms, so moves are coalesced to one every 17 ms.
#import "common.h"
#import "keymap.h"
#import <CoreGraphics/CoreGraphics.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
#include <os/lock.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

typedef void *(*ButtonFn)(int source, int direction, int target);
typedef void *(*MouseFn)(CGPoint *pt, CGPoint *pt2, int target, long type, unsigned long button, double w, double h);
typedef void *(*KeyFn)(int usage, int direction);

static ButtonFn fButton;
static MouseFn fMouse;
static KeyFn fKey;
static id gHid;
static bool gButtonOk[SIM_BUTTON_MAX + 1];  // by SIM_BUTTON_*

// Button sources (IndigoHIDMessageForButton), target 0x33. Home was measured
// in the spike; the others come from idb's Indigo.h and are offered only when
// the self-check lists them for this Xcode build.
static const int BUTTON_SOURCE[5] = {0, 0x0, 0x1, 0xbb8, 0x400002};
static const char *const BUTTON_NAME[SIM_BUTTON_MAX + 1] = {"",           "home",      "lock",      "side",        "siri",
                                                           "pose-closed", "pose-book", "pose-open", "turn-portrait", "turn-right",
                                                           "turn-left"};
#define BUTTON_TARGET 0x33
#define TOUCH_TARGET 0x32
#define EV_DOWN 1
#define EV_UP 2
#define EV_DRAG 6

// ---- gCtlQ state ----
static bool c_down;               // a finger is down, as far as accepted messages go
static bool c_refused;            // the last down was refused: its moves and up are dropped quietly
static double c_lastTouchMs;
static double c_tokens = SIM_INPUT_BURST, c_tokensAt;
static double c_lastLimitErr = -1e9;
static _Atomic int gQueued;
static _Atomic int64_t gQueuedWorkUs;  // estimated time the queued HID jobs take
static _Atomic double gKeyEventMs = SIM_KEY_EVENT_MS;  // measured time per key event
static _Atomic uint32_t gCancelGen;
static _Atomic bool gHidDead, gExiting;
static void *gHidQKey = &gHidQKey;  // marks gHidQ (dispatch_get_specific)

// ---- the pending move (gCtlQ writes, gHidQ takes) ----
static os_unfair_lock gMoveLock = OS_UNFAIR_LOCK_INIT;
static bool m_pending;
static uint16_t m_x, m_y;
static uint32_t m_id;

// ---- gHidQ state ----
static bool h_down;
static double h_x, h_y;
static double h_lastDragMs = -1e9;
static double h_lastKeyMs = -1e9;
static bool h_keys[256];
static bool h_buttons[SIM_BUTTON_MAX + 1];
static double h_failAt[2] = {-1e9, -1e9};
static bool h_restarted;

// ---- stats ----
static _Atomic uint64_t s_events, s_coalesced, s_retries, s_failed;

static int hid_send(void *msg, double waitSec);

// ---------- the route inside the simulator (gHidQ) ----------

static int gInjFd = -1;  // the program's input; -1 while the classic route is used
static pid_t gInjPid;
// Consumer-page usages: Menu (Home) and Power (Lock, and the side button).
static const char *const INJ_BUTTON[SIM_BUTTON_MAX + 1] = {NULL, "c 40", "c 30", "c 30", NULL, NULL, NULL, NULL, NULL, NULL, NULL};
// The pose and turn buttons are one whole line to the program, sent on the
// press: the hinge in degrees (closed 0, book 130, open 180, as Xcode's Device
// Hub sends them) and the way the device is held.
static const char *const INJ_LINE[SIM_BUTTON_MAX + 1] = {NULL, NULL, NULL, NULL, NULL, "h 0", "h 130", "h 180", "o p", "o r", "o l"};
static bool gInjPose;  // the program found the service that takes them

static void inj_stop(void) {
  if (gInjFd >= 0) close(gInjFd);  // it lifts a finger left down and exits
  gInjFd = -1;
  if (gInjPid > 0) {
    int st;
    if (waitpid(gInjPid, &st, WNOHANG) == 0) {
      kill(gInjPid, SIGTERM);
      waitpid(gInjPid, &st, 0);
    }
  }
  gInjPid = 0;
}

static NSString *inj_screen_uuid(void) {
  @try {
    id d = dev_screen();
    SEL sp = sel_registerName("screenProperties"), un = sel_registerName("uniqueId");
    id props = [d respondsToSelector:sp] ? ((id(*)(id, SEL))objc_msgSend)(d, sp) : nil;
    id u = [props respondsToSelector:un] ? ((id(*)(id, SEL))objc_msgSend)(props, un) : nil;
    if ([u isKindOfClass:[NSUUID class]]) return [(NSUUID *)u UUIDString];
    if ([u isKindOfClass:[NSString class]]) return u;
  } @catch (NSException *e) {
  }
  return nil;
}

// Starts the program for the streamed screen. False when this simulator has
// no need of it (it answers "none"), or it isn't built, or it won't start.
static bool inj_start(void) {
  inj_stop();
  char self[PATH_MAX];
  uint32_t n = sizeof self;
  if (_NSGetExecutablePath(self, &n) != 0) return false;
  NSString *tool = [[NSString stringWithUTF8String:self] stringByAppendingString:@"-inject"];
  NSString *uuid = inj_screen_uuid(), *dir = dev_developer_dir(), *udid = nil;
  @try {
    id u = ((id(*)(id, SEL))objc_msgSend)(dev_device(), sel_registerName("UDID"));
    if ([u isKindOfClass:[NSUUID class]]) udid = [(NSUUID *)u UUIDString];
  } @catch (NSException *e) {
  }
  if (uuid.length != 36 || !udid || !dir || access(tool.fileSystemRepresentation, X_OK) != 0) return false;
  NSString *simctl = [dir stringByAppendingPathComponent:@"usr/bin/simctl"];
  int in[2], out[2];
  if (pipe(in) != 0) return false;
  if (pipe(out) != 0) {
    close(in[0]);
    close(in[1]);
    return false;
  }
  fcntl(in[1], F_SETFD, FD_CLOEXEC);
  fcntl(out[0], F_SETFD, FD_CLOEXEC);
  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_adddup2(&fa, in[0], 0);
  posix_spawn_file_actions_adddup2(&fa, out[1], 1);
  posix_spawn_file_actions_addclose(&fa, in[0]);
  posix_spawn_file_actions_addclose(&fa, out[1]);
  char *const argv[] = {(char *)"simctl",
                        (char *)"spawn",
                        (char *)udid.UTF8String,
                        (char *)tool.fileSystemRepresentation,
                        (char *)"--display",
                        (char *)uuid.UTF8String,
                        NULL};
  pid_t pid = 0;
  int rc = posix_spawn(&pid, simctl.fileSystemRepresentation, &fa, NULL, argv, environ);
  posix_spawn_file_actions_destroy(&fa);
  close(in[0]);
  close(out[1]);
  if (rc != 0) {
    close(in[1]);
    close(out[0]);
    return false;
  }
  // Its first line: "ready", or "none" where the classic route is the one.
  char line[16] = {0};
  size_t got = 0;
  double end = mono_ms() + 5000;
  while (got < sizeof line - 1 && !memchr(line, '\n', got)) {
    struct pollfd pf = {out[0], POLLIN, 0};
    double left = end - mono_ms();
    if (left <= 0 || poll(&pf, 1, (int)left) <= 0) break;
    ssize_t r = read(out[0], line + got, sizeof line - 1 - got);
    if (r <= 0) break;
    got += (size_t)r;
  }
  close(out[0]);
  gInjPid = pid;
  if (strncmp(line, "ready", 5) != 0) {
    close(in[1]);
    inj_stop();
    return false;
  }
  gInjPose = strncmp(line, "ready pose", 10) == 0;
  gInjFd = in[1];
  LOGI("input goes through the simulator's own services (screen %s)", uuid.UTF8String);
  return true;
}

static bool inj_write(const char *line) {
  size_t len = strlen(line), done = 0;
  while (done < len) {
    ssize_t w = write(gInjFd, line + done, len - done);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) return false;
    done += (size_t)w;
  }
  atomic_fetch_add(&s_events, 1);
  return true;
}

static bool inj_touch(double rx, double ry, int ev) {
  char line[64];
  snprintf(line, sizeof line, "t %c %.5f %.5f\n", ev == EV_DOWN ? 'd' : ev == EV_UP ? 'u' : 'm', rx, ry);
  return inj_write(line);
}

static bool inj_key(const char *pageAndUsage, int usage, bool down) {
  char line[48];
  if (pageAndUsage) snprintf(line, sizeof line, "k %s %d\n", pageAndUsage, down ? 1 : 0);
  else snprintf(line, sizeof line, "k 7 %x %d\n", usage, down ? 1 : 0);
  return inj_write(line);
}

static inline id msg_init_hid(Class c, id device, NSError **err) {
  return ((id(*)(id, SEL, id, NSError **))objc_msgSend)([c alloc], sel_registerName("initWithDevice:error:"), device, err);
}

static bool hid_create(NSString **error) {
  @try {
    NSError *err = nil;
    gHid = msg_init_hid(NSClassFromString(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient"), dev_device(), &err);
    if (!gHid && error) *error = err.localizedDescription ?: @"no HID client";
    if (gHid) inj_start();
    return gHid != nil;
  } @catch (NSException *e) {
    if (error) *error = e.reason;
    return false;
  }
}

bool input_init(NSArray<NSString *> *buttons, NSString **error) {
  fButton = (ButtonFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForButton");
  fMouse = (MouseFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForMouseNSEvent");
  fKey = (KeyFn)dlsym(RTLD_DEFAULT, "IndigoHIDMessageForKeyboardArbitrary");
  for (int b = 1; b <= 4; b++) gButtonOk[b] = [buttons containsObject:@(BUTTON_NAME[b])];
  c_tokensAt = mono_ms();
  dispatch_queue_set_specific(gHidQ, gHidQKey, gHidQKey, NULL);
  if (!hid_create(error)) return false;
  for (int b = SIM_BUTTON_POSE_CLOSED; b <= SIM_BUTTON_MAX; b++) gButtonOk[b] = gInjPose;
  // A helper that died with a finger down left it down on the device: the
  // next touch would continue that old gesture. Lift it where it was.
  double x, y;
  if (gInjFd < 0 && lock_read_finger(&x, &y)) {
    LOGW("a finger was left down by an earlier helper; lifting it");
    CGPoint p = {x, y};
    void *m = fMouse(&p, NULL, TOUCH_TARGET, EV_UP, 0, 1.0, 1.0);
    if (!m) {
      usleep(17000);
      m = fMouse(&p, NULL, TOUCH_TARGET, EV_UP, 0, 1.0, 1.0);
    }
    if (m) hid_send(m, 1.0);
    h_lastDragMs = mono_ms();
  }
  lock_write_finger(false, 0, 0);
  return true;
}

// ---------- sending (gHidQ, or the exit path) ----------

// 0 sent, 1 failed. The message is freed by the HID client.
static int hid_send(void *msg, double waitSec) {
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSString *errText = nil;
  @try {
    ((void (*)(id, SEL, void *, BOOL, dispatch_queue_t, void (^)(NSError *)))objc_msgSend)(
        gHid, sel_registerName("sendWithMessage:freeWhenDone:completionQueue:completion:"), msg, YES,
        dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^(NSError *e) {
          if (e) errText = e.localizedDescription ?: @"error";
          dispatch_semaphore_signal(sem);
        });
  } @catch (NSException *e) {
    LOGE("sending input raised %s", e.reason.UTF8String);
    return 1;
  }
  if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(waitSec * NSEC_PER_SEC)))) {
    LOGW("input: no answer in %.1f s", waitSec);
    return 1;
  }
  if (errText) {
    LOGW("input error: %s", errText.UTF8String);
    NSString *l = errText.lowercaseString;
    if ([l containsString:@"device"] || [l containsString:@"not found"] || [l containsString:@"invalid"])
      device_poll_now();
    return 1;
  }
  atomic_fetch_add(&s_events, 1);
  return 0;
}

// Two failures in 10 s: make a new HID client once. If that fails too,
// input answers device_not_ready until the device poll ends the helper.
static void note_failure(void) {
  atomic_fetch_add(&s_failed, 1);
  double now = mono_ms();
  h_failAt[0] = h_failAt[1];
  h_failAt[1] = now;
  if (now - h_failAt[0] > 10000) return;
  if (h_restarted) {
    atomic_store(&gHidDead, true);
    return;
  }
  h_restarted = true;
  NSString *err = nil;
  if (hid_create(&err)) {
    out_event_warn("hid_restarted", @"The touch connection was restarted.");
    LOGW("HID client restarted");
  } else {
    LOGE("HID client restart failed: %s", err.UTF8String ?: "?");
    atomic_store(&gHidDead, true);
  }
}

static void pace(double *last, double gapMs) {
  double wait = *last + gapMs - mono_ms();
  if (wait > 0) usleep((useconds_t)(wait * 1000));
}

static bool send_touch(double rx, double ry, int ev) {
  if (gInjFd >= 0) {
    pace(&h_lastDragMs, SIM_DRAG_SPACING_MS);
    h_lastDragMs = mono_ms();
    if (!inj_touch(rx, ry, ev)) {
      note_failure();
      return false;
    }
    h_x = rx;
    h_y = ry;
    if (ev == EV_DOWN) h_down = true;
    if (ev == EV_UP) h_down = false;
    lock_write_finger(h_down, h_x, h_y);
    return true;
  }
  int tries = ev == EV_DRAG ? 4 : 2;
  for (int i = 0; i < tries; i++) {
    pace(&h_lastDragMs, SIM_DRAG_SPACING_MS);
    CGPoint p = {rx, ry};
    void *m = fMouse(&p, NULL, TOUCH_TARGET, ev, 0, 1.0, 1.0);
    if (m) {
      h_lastDragMs = mono_ms();
      if (hid_send(m, 2.0) == 0) {
        h_x = rx;
        h_y = ry;
        if (ev == EV_DOWN) h_down = true;
        if (ev == EV_UP) h_down = false;
        lock_write_finger(h_down, h_x, h_y);
        return true;
      }
      note_failure();
      return false;
    }
    atomic_fetch_add(&s_retries, 1);
    h_lastDragMs = mono_ms();
  }
  atomic_fetch_add(&s_failed, 1);
  return false;
}

static bool send_key(int usage, bool down) {
  // Text and keys are paced to SIM_INPUT_PER_SECOND events a second.
  double t0 = mono_ms();
  pace(&h_lastKeyMs, 1000.0 / SIM_INPUT_PER_SECOND);
  h_lastKeyMs = mono_ms();
  if (gInjFd >= 0) {
    if (!inj_key(NULL, usage, down)) {
      note_failure();
      return false;
    }
  } else {
    void *m = fKey(usage, down ? 1 : 2);
    if (!m) {
      atomic_fetch_add(&s_failed, 1);
      return false;
    }
    if (hid_send(m, 2.0)) {
      note_failure();
      return false;
    }
  }
  // How long a key event really takes (each waits for its delivery), so
  // queued typing is charged its real time.
  double took = mono_ms() - t0, est = atomic_load(&gKeyEventMs);
  if (took > 0 && took < 2000) atomic_store(&gKeyEventMs, est * 0.9 + took * 0.1);
  if (usage >= 0 && usage < 256) h_keys[usage] = down;
  return true;
}

static bool send_button(int b, bool down) {
  if (INJ_LINE[b]) {
    if (!down) return true;
    char line[16];
    snprintf(line, sizeof line, "%s\n", INJ_LINE[b]);
    if (gInjFd < 0 || !gInjPose || !inj_write(line)) {
      atomic_fetch_add(&s_failed, 1);
      return false;
    }
    return true;
  }
  if (gInjFd >= 0) {
    if (!INJ_BUTTON[b]) {
      atomic_fetch_add(&s_failed, 1);
      return false;
    }
    if (!inj_key(INJ_BUTTON[b], 0, down)) {
      note_failure();
      return false;
    }
    h_buttons[b] = down;
    return true;
  }
  void *m = fButton(BUTTON_SOURCE[b], down ? 1 : 2, BUTTON_TARGET);
  if (!m) {
    atomic_fetch_add(&s_failed, 1);
    return false;
  }
  if (hid_send(m, 2.0)) {
    note_failure();
    return false;
  }
  h_buttons[b] = down;
  return true;
}

// Lets go of everything held, sharing one deadline across all of it.
// Runs on gHidQ (or on the way out when gHidQ didn't answer in time).
static void release_all(double budgetSec) {
  double end = mono_ms() + budgetSec * 1000.0;
#define LEFT() ({ double l_ = (end - mono_ms()) / 1000.0; l_ > 0 ? l_ : 0; })
  if (gInjFd >= 0) {
    if (h_down) inj_touch(h_x, h_y, EV_UP);
    h_down = false;
    lock_write_finger(false, h_x, h_y);
    for (int u = 0; u < 256; u++) {
      if (h_keys[u]) inj_key(NULL, u, false);
      h_keys[u] = false;
    }
    for (int b = 1; b <= 4; b++) {
      if (h_buttons[b] && INJ_BUTTON[b]) inj_key(INJ_BUTTON[b], 0, false);
      h_buttons[b] = false;
    }
    return;
  }
  if (h_down) {
    CGPoint p = {h_x, h_y};
    void *m = fMouse(&p, NULL, TOUCH_TARGET, EV_UP, 0, 1.0, 1.0);
    if (!m && LEFT() > 0.02) {
      usleep(17000);
      m = fMouse(&p, NULL, TOUCH_TARGET, EV_UP, 0, 1.0, 1.0);
    }
    if (m && LEFT() > 0) hid_send(m, LEFT());
    else if (m) free(m);
    h_down = false;
    lock_write_finger(false, h_x, h_y);
  }
  for (int u = 0; u < 256; u++) {
    if (!h_keys[u]) continue;
    h_keys[u] = false;
    if (LEFT() <= 0) continue;
    void *m = fKey(u, 2);
    if (m) hid_send(m, LEFT());
  }
  for (int b = 1; b <= 4; b++) {
    if (!h_buttons[b]) continue;
    h_buttons[b] = false;
    if (LEFT() <= 0) continue;
    void *m = fButton(BUTTON_SOURCE[b], 2, BUTTON_TARGET);
    if (m) hid_send(m, LEFT());
  }
#undef LEFT
}

// ---------- queueing ----------

typedef void (^HidJob)(bool cancelled);

// workMs: about how long the job keeps gHidQ busy. Queued work is capped
// at SIM_INPUT_QUEUE_MS_MAX, so input never waits behind minutes of typing.
static void enqueue_work(double workMs, HidJob job) {
  uint32_t gen = atomic_load(&gCancelGen);
  int64_t us = (int64_t)(workMs * 1000.0);
  atomic_fetch_add(&gQueued, 1);
  atomic_fetch_add(&gQueuedWorkUs, us);
  dispatch_async(gHidQ, ^{
    bool cancelled = gen != atomic_load(&gCancelGen) || atomic_load(&gExiting);
    @autoreleasepool {
      job(cancelled);
    }
    atomic_fetch_sub(&gQueuedWorkUs, us);
    atomic_fetch_sub(&gQueued, 1);
  });
}

static void enqueue(HidJob job) { enqueue_work(SIM_DRAG_SPACING_MS, job); }

// A job fits when the queue has room for it: queued input never adds up
// to more than SIM_INPUT_QUEUE_MS_MAX.
static bool work_fits(double workMs) {
  double queued = atomic_load(&gQueuedWorkUs) / 1000.0;
  return queued + workMs <= SIM_INPUT_QUEUE_MS_MAX;
}

static void too_much_waiting(uint32_t id, uint8_t type) {
  out_error(id, SIM_E_BUSY, type, "too much input is waiting: about %.0f s", atomic_load(&gQueuedWorkUs) / 1e6);
}

static bool still_current(uint32_t gen) { return gen == atomic_load(&gCancelGen) && !atomic_load(&gExiting); }

static void reply(uint32_t id, bool ok, uint8_t type, const char *what) {
  if (!id) {
    if (!ok) out_error(0, SIM_E_INPUT_FAILED, type, "%s", what);
    return;
  }
  if (ok) out_ok(id, nil);
  else out_error(id, SIM_E_INPUT_FAILED, type, "%s", what);
}

// Token bucket over all input messages.
static bool take_token(void) {
  double now = mono_ms();
  c_tokens += (now - c_tokensAt) * SIM_INPUT_PER_SECOND / 1000.0;
  if (c_tokens > SIM_INPUT_BURST) c_tokens = SIM_INPUT_BURST;
  c_tokensAt = now;
  if (c_tokens < 1) return false;
  c_tokens -= 1;
  return true;
}

static void limited(uint32_t id, uint8_t type) {
  // A flood of fire-and-forget messages gets one error every 100 ms, not one each.
  double now = mono_ms();
  if (!id && now - c_lastLimitErr < 100) return;
  if (!id) c_lastLimitErr = now;
  out_error(id, SIM_E_RATE_LIMITED, type, "too much input: at most %d messages a second", SIM_INPUT_PER_SECOND);
}

static inline double frac(uint16_t v) { return v / 65535.0; }

// ---------- messages (gCtlQ) ----------

static void do_touch(uint32_t id, const uint8_t *b) {
  uint8_t phase = b[0], finger = b[1];
  uint16_t x = rd16(b + 2), y = rd16(b + 4);
  if (phase < SIM_TOUCH_DOWN || phase > SIM_TOUCH_UP) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TOUCH, "phase must be 1, 2 or 3");
    return;
  }
  if (finger != 0) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TOUCH, "finger must be 0: this helper has one finger");
    return;
  }
  if (rd16(b + 6) != 0) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TOUCH, "reserved must be 0");
    return;
  }
  if (phase != SIM_TOUCH_DOWN && !c_down && c_refused) {
    if (phase == SIM_TOUCH_UP) c_refused = false;
    return;
  }
  if (phase != SIM_TOUCH_DOWN && !c_down) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TOUCH, "phase: a move or up needs a down first");
    return;
  }
  if (phase == SIM_TOUCH_MOVE) {
    c_lastTouchMs = mono_ms();
    os_unfair_lock_lock(&gMoveLock);
    bool had = m_pending;
    uint32_t oldId = m_id;
    m_pending = true;
    m_x = x;
    m_y = y;
    m_id = id;
    os_unfair_lock_unlock(&gMoveLock);
    if (had) {
      atomic_fetch_add(&s_coalesced, 1);
      if (oldId) out_ok(oldId, @{@"coalesced" : @YES});
      return;
    }
    enqueue(^(bool cancelled) {
      os_unfair_lock_lock(&gMoveLock);
      bool have = m_pending;
      uint16_t mx = m_x, my = m_y;
      uint32_t mid = m_id;
      os_unfair_lock_unlock(&gMoveLock);
      if (!have) return;
      if (cancelled || !h_down) {
        os_unfair_lock_lock(&gMoveLock);
        m_pending = false;
        os_unfair_lock_unlock(&gMoveLock);
        reply(mid, false, SIM_T_TOUCH, "cancelled");
        return;
      }
      pace(&h_lastDragMs, SIM_DRAG_SPACING_MS);  // wait for the due time, then take the newest point
      os_unfair_lock_lock(&gMoveLock);
      mx = m_x;
      my = m_y;
      mid = m_id;
      m_pending = false;
      os_unfair_lock_unlock(&gMoveLock);
      bool ok = send_touch(frac(mx), frac(my), EV_DRAG);
      if (mid || !ok) reply(mid, ok, SIM_T_TOUCH, "the move wasn't delivered");
    });
    return;
  }
  if (phase == SIM_TOUCH_DOWN) {
    if (atomic_load(&gQueued) >= SIM_HID_QUEUE_MAX || !take_token()) {
      limited(id, SIM_T_TOUCH);
      c_refused = true;
      return;
    }
    if (!work_fits(SIM_DRAG_SPACING_MS)) {
      too_much_waiting(id, SIM_T_TOUCH);
      c_refused = true;
      return;
    }
    c_down = true;
    c_refused = false;
  } else {
    take_token();  // an up is always accepted, so a finger is never left down
    c_down = false;
  }
  c_lastTouchMs = mono_ms();
  enqueue(^(bool cancelled) {
    if (cancelled) {
      reply(id, false, SIM_T_TOUCH, "cancelled");
      return;
    }
    bool ok;
    if (phase == SIM_TOUCH_DOWN) {
      if (h_down) send_touch(h_x, h_y, EV_UP);  // a down while down: lift first
      ok = send_touch(frac(x), frac(y), EV_DOWN);
    } else {
      if (!h_down) {
        reply(id, true, SIM_T_TOUCH, "");
        return;
      }
      ok = send_touch(frac(x), frac(y), EV_UP);
      if (!ok) h_down = false;
    }
    if (id || !ok) reply(id, ok, SIM_T_TOUCH, "the touch wasn't delivered");
  });
}

static void do_swipe(uint32_t id, const uint8_t *b) {
  uint16_t x1 = rd16(b), y1 = rd16(b + 2), x2 = rd16(b + 4), y2 = rd16(b + 6), ms = rd16(b + 8);
  uint8_t steps = b[10];
  if (ms < SIM_SWIPE_MS_MIN || ms > SIM_SWIPE_MS_MAX) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_SWIPE, "durationMs must be %d..%d", SIM_SWIPE_MS_MIN, SIM_SWIPE_MS_MAX);
    return;
  }
  if (steps < SIM_SWIPE_STEPS_MIN || steps > SIM_SWIPE_STEPS_MAX) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_SWIPE, "steps must be %d..%d", SIM_SWIPE_STEPS_MIN, SIM_SWIPE_STEPS_MAX);
    return;
  }
  if (b[11] != 0) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_SWIPE, "reserved must be 0");
    return;
  }
  if (c_down) {
    out_error(id, SIM_E_BUSY, SIM_T_SWIPE, "a finger is down");
    return;
  }
  double work = (ms > (steps + 2) * SIM_DRAG_SPACING_MS ? ms : (steps + 2) * SIM_DRAG_SPACING_MS);
  if (!work_fits(work)) {
    too_much_waiting(id, SIM_T_SWIPE);
    return;
  }
  if (atomic_load(&gQueued) >= SIM_HID_QUEUE_MAX || !take_token()) {
    limited(id, SIM_T_SWIPE);
    return;
  }
  uint32_t gen = atomic_load(&gCancelGen);
  enqueue_work(work, ^(bool cancelled) {
    if (cancelled) {
      reply(id, false, SIM_T_SWIPE, "cancelled");
      return;
    }
    double gap = (double)ms / steps;
    if (gap < SIM_DRAG_SPACING_MS) gap = SIM_DRAG_SPACING_MS;
    if (!send_touch(frac(x1), frac(y1), EV_DOWN)) {
      reply(id, false, SIM_T_SWIPE, "the swipe wasn't delivered");
      return;
    }
    for (int i = 1; i <= steps; i++) {
      if (!still_current(gen)) {
        send_touch(h_x, h_y, EV_UP);
        reply(id, false, SIM_T_SWIPE, "cancelled");
        return;
      }
      double t = (double)i / steps;
      pace(&h_lastDragMs, gap);
      send_touch(frac(x1) + (frac(x2) - frac(x1)) * t, frac(y1) + (frac(y2) - frac(y1)) * t, EV_DRAG);
    }
    bool ok = send_touch(frac(x2), frac(y2), EV_UP);
    if (!ok) h_down = false;
    reply(id, ok, SIM_T_SWIPE, "the swipe wasn't finished");
  });
}

static void do_button(uint32_t id, const uint8_t *b) {
  uint8_t btn = b[0], action = b[1];
  uint16_t hold = rd16(b + 2);
  if (btn < SIM_BUTTON_HOME || btn > SIM_BUTTON_MAX) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_BUTTON, "button must be 1..%d", SIM_BUTTON_MAX);
    return;
  }
  if (!gButtonOk[btn]) {
    out_error(id, SIM_E_NOT_SUPPORTED, SIM_T_BUTTON, "the %s button isn't available with this Xcode", BUTTON_NAME[btn]);
    return;
  }
  if (action < SIM_ACTION_PRESS || action > SIM_ACTION_UP) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_BUTTON, "action must be 1, 2 or 3");
    return;
  }
  if (action == SIM_ACTION_PRESS ? (hold != 0 && (hold < SIM_HOLD_MS_MIN || hold > SIM_HOLD_MS_MAX)) : hold != 0) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_BUTTON, "holdMs must be 0 or %d..%d for a press, 0 otherwise", SIM_HOLD_MS_MIN,
              SIM_HOLD_MS_MAX);
    return;
  }
  double work = action == SIM_ACTION_PRESS ? (hold ? hold : SIM_HOLD_MS_DEFAULT) + 20 : 10;
  if (!work_fits(work)) {
    too_much_waiting(id, SIM_T_BUTTON);
    return;
  }
  if (atomic_load(&gQueued) >= SIM_HID_QUEUE_MAX || !take_token()) {
    limited(id, SIM_T_BUTTON);
    return;
  }
  uint32_t gen = atomic_load(&gCancelGen);
  enqueue_work(work, ^(bool cancelled) {
    if (cancelled) {
      reply(id, false, SIM_T_BUTTON, "cancelled");
      return;
    }
    bool ok;
    if (action == SIM_ACTION_PRESS) {
      ok = send_button(btn, true);
      if (ok) {
        double until = mono_ms() + (hold ? hold : SIM_HOLD_MS_DEFAULT);
        while (mono_ms() < until && still_current(gen)) usleep(10000);
        ok = send_button(btn, false);
      }
    } else {
      ok = send_button(btn, action == SIM_ACTION_DOWN);
    }
    reply(id, ok, SIM_T_BUTTON, "the button press wasn't delivered");
  });
}

static const int MOD_USAGE[4] = {225, 224, 226, 227};  // shift, control, option, command

static void do_key(uint32_t id, const uint8_t *b) {
  uint16_t usage = rd16(b);
  uint8_t action = b[2], mods = b[3];
  if (usage < SIM_USAGE_MIN || usage > SIM_USAGE_MAX) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_HIDKEY, "usage must be %d..%d", SIM_USAGE_MIN, SIM_USAGE_MAX);
    return;
  }
  if (action < SIM_ACTION_PRESS || action > SIM_ACTION_UP) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_HIDKEY, "action must be 1, 2 or 3");
    return;
  }
  if (mods > 15 || (mods && action != SIM_ACTION_PRESS)) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_HIDKEY, "modifiers must be 0..15, and only with a press");
    return;
  }
  double work = (2 + 2 * __builtin_popcount(mods)) * atomic_load(&gKeyEventMs);
  if (!work_fits(work)) {
    too_much_waiting(id, SIM_T_HIDKEY);
    return;
  }
  if (atomic_load(&gQueued) >= SIM_HID_QUEUE_MAX || !take_token()) {
    limited(id, SIM_T_HIDKEY);
    return;
  }
  enqueue_work(work, ^(bool cancelled) {
    if (cancelled) {
      reply(id, false, SIM_T_HIDKEY, "cancelled");
      return;
    }
    bool ok = true;
    if (action == SIM_ACTION_PRESS) {
      for (int i = 0; i < 4 && ok; i++)
        if (mods & (1 << i)) ok = send_key(MOD_USAGE[i], true);
      if (ok) ok = send_key(usage, true) && send_key(usage, false);
      for (int i = 3; i >= 0; i--)
        if (mods & (1 << i)) send_key(MOD_USAGE[i], false);
    } else {
      ok = send_key(usage, action == SIM_ACTION_DOWN);
    }
    reply(id, ok, SIM_T_HIDKEY, "the key wasn't delivered");
  });
}

typedef struct {
  uint32_t cp;
  uint8_t usage, shift;
} KeyRow;
#define SIM_KEY(c, u, s) {c, u, s},
static const KeyRow KEYMAP[] = {SIM_KEYMAP_ROWS};
#undef SIM_KEY

static const KeyRow *key_for(uint32_t cp) {
  for (size_t i = 0; i < sizeof KEYMAP / sizeof KEYMAP[0]; i++)
    if (KEYMAP[i].cp == cp) return &KEYMAP[i];
  return NULL;
}

// Strict UTF-8: no overlong forms, no surrogates, nothing above U+10FFFF.
// Returns the number of scalars, or -1.
static int utf8_decode(const uint8_t *s, uint32_t n, uint32_t *out, int max) {
  int count = 0;
  for (uint32_t i = 0; i < n;) {
    uint8_t c = s[i];
    uint32_t cp, need;
    if (c < 0x80) { cp = c; need = 0; }
    else if (c >= 0xC2 && c <= 0xDF) { cp = c & 0x1F; need = 1; }
    else if (c >= 0xE0 && c <= 0xEF) { cp = c & 0x0F; need = 2; }
    else if (c >= 0xF0 && c <= 0xF4) { cp = c & 0x07; need = 3; }
    else return -1;
    if (need && i + need >= n) return -1;
    for (uint32_t k = 1; k <= need; k++) {
      uint8_t cc = s[i + k];
      if ((cc & 0xC0) != 0x80) return -1;
      cp = (cp << 6) | (cc & 0x3F);
    }
    if ((need == 2 && cp < 0x800) || (need == 3 && (cp < 0x10000 || cp > 0x10FFFF))) return -1;
    if (cp >= 0xD800 && cp <= 0xDFFF) return -1;
    if (count >= max) return -2;
    out[count++] = cp;
    i += need + 1;
  }
  return count;
}

static void do_text(uint32_t id, const uint8_t *b, uint32_t n) {
  static uint32_t cps[SIM_TEXT_MAX_CHARS];
  int count = utf8_decode(b, n, cps, SIM_TEXT_MAX_CHARS);
  if (count == -2) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TEXT, "text is over %d characters", SIM_TEXT_MAX_CHARS);
    return;
  }
  if (count <= 0) {
    out_error(id, SIM_E_BAD_VALUE, SIM_T_TEXT, "text must be valid UTF-8");
    return;
  }
  KeyRow *rows = malloc(sizeof(KeyRow) * (size_t)count);
  for (int i = 0; i < count; i++) {
    if (cps[i] == 0) {
      free(rows);
      out_error(id, SIM_E_BAD_VALUE, SIM_T_TEXT, "text has a NUL character");
      return;
    }
    const KeyRow *k = key_for(cps[i]);
    if (!k) {
      free(rows);
      out_error(id, SIM_E_TEXT_UNMAPPABLE, SIM_T_TEXT, "at %d", i);
      return;
    }
    rows[i] = *k;
  }
  // Each character is 2 key events, or 4 with Shift: the text is charged
  // that long against the queue. A text that alone would take longer than
  // the queue may hold is refused: the caller sends it in parts.
  int events = 0;
  for (int i = 0; i < count; i++) events += rows[i].shift ? 4 : 2;
  double per = atomic_load(&gKeyEventMs), work = events * per;
  if (work > SIM_INPUT_QUEUE_MS_MAX) {
    free(rows);
    out_error(id, SIM_E_TOO_LARGE, SIM_T_TEXT, "this text would take about %.0f s to type; send at most about %d characters at a time",
              work / 1000, (int)(SIM_INPUT_QUEUE_MS_MAX / (per * events / count)));
    return;
  }
  if (!work_fits(work)) {
    free(rows);
    too_much_waiting(id, SIM_T_TEXT);
    return;
  }
  if (atomic_load(&gQueued) >= SIM_HID_QUEUE_MAX || !take_token()) {
    free(rows);
    limited(id, SIM_T_TEXT);
    return;
  }
  LOGI("text: %d characters", count);
  uint32_t gen = atomic_load(&gCancelGen);
  enqueue_work(work, ^(bool cancelled) {
    bool ok = !cancelled;
    const char *why = "cancelled";
    for (int i = 0; i < count && ok; i++) {
      if (!still_current(gen)) {
        ok = false;
        break;
      }
      if (rows[i].shift && !send_key(225, true)) { ok = false; why = "the text wasn't delivered"; break; }
      bool k = send_key(rows[i].usage, true) && send_key(rows[i].usage, false);
      if (rows[i].shift) send_key(225, false);
      if (!k) { ok = false; why = "the text wasn't delivered"; }
    }
    free(rows);
    reply(id, ok, SIM_T_TEXT, why);
  });
}

static void do_cancel(uint32_t id) {
  atomic_fetch_add(&gCancelGen, 1);
  os_unfair_lock_lock(&gMoveLock);
  bool had = m_pending;
  uint32_t oldId = m_id;
  m_pending = false;
  os_unfair_lock_unlock(&gMoveLock);
  if (had && oldId) out_error(oldId, SIM_E_INPUT_FAILED, SIM_T_TOUCH, "cancelled");
  c_down = false;
  enqueue_work(0, ^(bool cancelled) {
    release_all(2.0);
    out_ok(id, nil);
  });
}

void input_handle(uint8_t type, uint32_t id, const uint8_t *b, uint32_t n) {
  // Lengths and ids were checked by the caller.
  if (atomic_load(&gHidDead) && type != SIM_T_INPUT_CANCEL) {
    out_error(id, SIM_E_DEVICE_NOT_READY, type, "the touch connection isn't working");
    return;
  }
  switch (type) {
    case SIM_T_TOUCH: do_touch(id, b); break;
    case SIM_T_SWIPE: do_swipe(id, b); break;
    case SIM_T_BUTTON: do_button(id, b); break;
    case SIM_T_HIDKEY: do_key(id, b); break;
    case SIM_T_TEXT: do_text(id, b, n); break;
    case SIM_T_INPUT_CANCEL: do_cancel(id); break;
    default: break;
  }
}

void input_tick(void) {
  // A finger left down for 30 s is lifted.
  if (c_down && mono_ms() - c_lastTouchMs > SIM_STUCK_TOUCH_MS) {
    c_down = false;
    LOGW("a finger was down for 30 s with no touch; lifting it");
    out_event_warn("touch_released", @"A finger was left down for 30 seconds, so it was lifted.");
    enqueue(^(bool cancelled) {
      if (h_down) send_touch(h_x, h_y, EV_UP);
    });
  }
}

void input_release_for_exit(void) {
  atomic_store(&gExiting, true);
  if (!gHid) return;
  // At most 200 ms in all. The release runs on gHidQ, after the job that is
  // running there now (every job checks gExiting and stops early), so the
  // HID state is never touched from two threads.
  if (dispatch_get_specific(gHidQKey)) {
    release_all(0.2);
    return;
  }
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  double start = mono_ms();
  dispatch_async(gHidQ, ^{
    double left = 0.2 - (mono_ms() - start) / 1000.0;
    if (left > 0.01) release_all(left);
    dispatch_semaphore_signal(done);
  });
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC)))
    LOGW("input wasn't released within 200 ms");
}

// The pose and turn buttons this device takes, by name (after input_init)
NSArray<NSString *> *input_extra_buttons(void) {
  NSMutableArray<NSString *> *out = [NSMutableArray array];
  for (int b = SIM_BUTTON_POSE_CLOSED; b <= SIM_BUTTON_MAX; b++)
    if (gButtonOk[b]) [out addObject:@(BUTTON_NAME[b])];
  return out;
}

NSDictionary *input_stats(void) {
  return @{
    @"events" : @(atomic_load(&s_events)),
    @"coalescedMoves" : @(atomic_load(&s_coalesced)),
    @"retries" : @(atomic_load(&s_retries)),
    @"failed" : @(atomic_load(&s_failed)),
    @"queued" : @(atomic_load(&gQueued)),
    @"queuedMs" : @(atomic_load(&gQueuedWorkUs) / 1000)
  };
}
