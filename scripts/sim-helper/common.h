// Shared by every part of the simulator helper: queues, clocks, logging,
// little-endian helpers and the calls between the parts.
#ifndef SIMHELPER_COMMON_H
#define SIMHELPER_COMMON_H

#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdatomic.h>
#include "wire.h"

#ifndef SIMHELPER_SOURCE
#define SIMHELPER_SOURCE "dev"
#endif

// One serial queue per job (see the design): ctl owns the protocol state,
// cap decides what to encode, jpg makes JPEGs and stills, hid sends input,
// out writes stdout.
extern dispatch_queue_t gCtlQ, gCapQ, gJpgQ, gHidQ, gOutQ;

// Clocks: monotonic, since the helper started.
void clock_init(void);
uint64_t mono_us(void);
double mono_ms(void);

// stderr only, one line each, at most 20 lines a second.
void slog_init(const char *udid);
void slog(const char *level, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
#define LOGI(...) slog("info", __VA_ARGS__)
#define LOGW(...) slog("warn", __VA_ARGS__)
#define LOGE(...) slog("error", __VA_ARGS__)

static inline uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline void wr16(uint8_t *p, uint16_t v) { p[0] = v & 0xff; p[1] = v >> 8; }
static inline void wr32(uint8_t *p, uint32_t v) {
  p[0] = v & 0xff; p[1] = (v >> 8) & 0xff; p[2] = (v >> 16) & 0xff; p[3] = (v >> 24) & 0xff;
}
static inline void wr64(uint8_t *p, uint64_t v) { wr32(p, (uint32_t)v); wr32(p + 4, (uint32_t)(v >> 32)); }

// ---- io.m: stdout writer and stdin reader ----
void out_init(void);
// Queues one frame: header, then head (may be NULL), then body.
void out_frame(uint8_t type, uint8_t flags, uint32_t id, const void *head, size_t hlen, const void *body, size_t blen);
void out_json(uint8_t type, uint32_t rid, id obj);
void out_ok(uint32_t rid, id obj);
void out_error(uint32_t id, uint16_t code, uint8_t about, const char *fmt, ...) __attribute__((format(printf, 4, 5)));
void out_event_warn(const char *code, NSString *text);
size_t out_queued_bytes(void);
uint64_t out_bytes_written(void);
void out_check_stall(void);
// Writes what is queued, waiting at most ms. Used on the way out.
void out_flush(int ms);
// Writes one framed JSON message with blocking writes (before the run loop starts).
void out_json_now(uint8_t type, id obj);

typedef void (^FrameHandler)(uint8_t type, uint8_t flags, uint16_t reserved, uint32_t id, const uint8_t *body, uint32_t len);
void in_start(FrameHandler handler);

// ---- main.m ----
// Releases input, sends ENDED, flushes and exits. Never returns.
void helper_exit(int code, const char *reason, NSString *text) __attribute__((noreturn));
void device_poll_now(void);
// The device lock file also records the holder's pid and whether its finger
// is down (and where), so a helper that starts after one that died can lift
// a finger the dead one left down. Only the lock file is written.
bool lock_read_finger(double *x, double *y);
void lock_write_finger(bool down, double x, double y);

// ---- device.m ----
typedef struct {
  NSString *version, *build;
} XcodeInfo;
bool dev_selfcheck(NSString *developerDir, NSMutableArray<NSString *> *missing, XcodeInfo *xcode, NSString **check,
                   NSArray<NSString *> **buttons);
// 0 found and booted; else SIM_EXIT_DEVICE with *reason "no_device" or "not_booted".
int dev_find(NSString *udid, const char **reason, NSString **state);
// 0 a screen was found (screen want when it has one and want >= 0, else the
// main one); SIM_EXIT_DEVICE (no_screen) or SIM_EXIT_UNSUPPORTED (pixel format).
int dev_find_screen(long want, const char **reason, NSString **missing);
id dev_device(void);
id dev_screen(void);
// How many screens the last dev_find_screen saw (2 on the iPhone Duo)
int dev_screen_count(void);
NSString *dev_developer_dir(void);
// The screen's current surface (+1 reference) or NULL while there is none.
IOSurfaceRef dev_copy_surface(void);
NSString *dev_state(void);
NSDictionary *dev_hello_device(void);
id dev_scale(void);
bool dev_register(NSUUID *uuid, void (^damage)(void), void (^surfaces)(void));
void dev_unregister(NSUUID *uuid);

// ---- encode.m ----
typedef struct {
  uint16_t maxLongSide;
  bool h264;
  uint8_t maxFps;
  uint32_t bitrate;
  uint8_t window;
  uint8_t encoder;
  uint8_t refine;
  bool forceKey;
  uint16_t keyIntervalS;
  bool jpeg;
  uint8_t jpegFps;
  uint16_t jpegLongSide;
  uint8_t jpegQuality;
  uint8_t jpegWindow;
} SimConfig;
void cap_init(void);
void cap_configure(SimConfig c, uint32_t id);
void cap_keyframe(uint32_t id);
void cap_ack(int stream, uint32_t seq);
void cap_still(uint32_t id, int format, int quality, int longSide);
// Fills d on gCapQ, then calls done there. Never blocks the caller.
void cap_status(NSMutableDictionary *d, void (^done)(void));
void cap_poll(void);
bool cap_no_surface(void);
void cap_tick_soon(void);
NSArray<NSString *> *cap_h264_encoders(void);

// ---- input.m ----
bool input_init(NSArray<NSString *> *buttons, NSString **error);
void input_handle(uint8_t type, uint32_t id, const uint8_t *b, uint32_t n);
void input_tick(void);
void input_release_for_exit(void);
NSDictionary *input_stats(void);
NSArray<NSString *> *input_extra_buttons(void);

#endif
