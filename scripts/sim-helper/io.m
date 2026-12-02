// stdout writer, stdin reader, clocks and logging.
//
// stdout is non-blocking and written only here, from a FIFO of whole frames,
// so a slow reader never blocks the encoder: video is bounded by the ack
// window upstream, and the FIFO only holds what was already sent on its way.
#import "common.h"
#include <fcntl.h>
#include <poll.h>
#include <stdarg.h>
#include <unistd.h>
#include <errno.h>
#include <mach/mach_time.h>
#include <os/lock.h>

// ---------- clocks ----------

static uint64_t gStartAbs;
static mach_timebase_info_data_t gTb;

void clock_init(void) {
  mach_timebase_info(&gTb);
  gStartAbs = mach_absolute_time();
}

uint64_t mono_us(void) {
  uint64_t d = mach_absolute_time() - gStartAbs;
  return (uint64_t)((__uint128_t)d * gTb.numer / gTb.denom / 1000);
}

double mono_ms(void) { return (double)mono_us() / 1000.0; }

// ---------- logging ----------

static char gLogTag[9] = "--------";
static os_unfair_lock gLogLock = OS_UNFAIR_LOCK_INIT;
static uint64_t gLogSecond;
static int gLogCount, gLogDropped;
static double gLastDropEvent = -1e9;

void slog_init(const char *udid) {
  if (!udid) return;
  snprintf(gLogTag, sizeof gLogTag, "%.8s", udid);
}

void slog(const char *level, const char *fmt, ...) {
  char line[600];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  for (char *c = line; *c; c++)
    if (*c == '\n' || *c == '\r') *c = ' ';
  uint64_t sec = mono_us() / 1000000;
  int dropped = 0;
  bool print = false;
  os_unfair_lock_lock(&gLogLock);
  if (sec != gLogSecond) {
    dropped = gLogDropped;
    gLogDropped = 0;
    gLogCount = 0;
    gLogSecond = sec;
  }
  if (gLogCount < 20) {
    gLogCount++;
    print = true;
  } else {
    gLogDropped++;
  }
  os_unfair_lock_unlock(&gLogLock);
  if (dropped) {
    fprintf(stderr, "simhelper %s warn %d lines dropped\n", gLogTag, dropped);
    double now = mono_ms();
    if (now - gLastDropEvent > 60000) {
      gLastDropEvent = now;
      out_event_warn("log_dropped", [NSString stringWithFormat:@"%d log lines were dropped", dropped]);
    }
  }
  if (print) fprintf(stderr, "simhelper %s %s %s\n", gLogTag, level, line);
}

// ---------- stdout ----------

typedef struct OutBuf {
  struct OutBuf *next;
  size_t len, off;
  uint8_t data[];
} OutBuf;

static os_unfair_lock gOutLock = OS_UNFAIR_LOCK_INIT;
static OutBuf *gHead, *gTail;
static _Atomic size_t gQueued;
static _Atomic uint64_t gWritten;
static _Atomic uint64_t gLastProgressMs;
static _Atomic bool gPumpScheduled;
static dispatch_source_t gWriteSrc;
static bool gWriteSrcOn;  // only touched on gOutQ
static _Atomic bool gOutClosed;
static _Atomic bool gOutOverflow;  // past the hard bound: the helper is ending

static void out_pump(void);

void out_init(void) {
  int fl = fcntl(1, F_GETFL);
  fcntl(1, F_SETFL, fl | O_NONBLOCK);
  gWriteSrc = dispatch_source_create(DISPATCH_SOURCE_TYPE_WRITE, 1, 0, gOutQ);
  dispatch_source_set_event_handler(gWriteSrc, ^{ out_pump(); });
  gWriteSrcOn = false;  // created suspended
}

size_t out_queued_bytes(void) { return atomic_load(&gQueued); }
uint64_t out_bytes_written(void) { return atomic_load(&gWritten); }

// Writes as much as the pipe takes. Returns 0 when all is written, 1 when
// the pipe is full, -1 when the reader is gone. Called with gOutLock held.
static int out_write_locked(void) {
  while (gHead) {
    OutBuf *b = gHead;
    ssize_t n = write(1, b->data + b->off, b->len - b->off);
    if (n > 0) {
      b->off += (size_t)n;
      atomic_fetch_sub(&gQueued, (size_t)n);
      atomic_fetch_add(&gWritten, (uint64_t)n);
      atomic_store(&gLastProgressMs, (uint64_t)mono_ms());
      if (b->off == b->len) {
        gHead = b->next;
        if (!gHead) gTail = NULL;
        free(b);
      }
      continue;
    }
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 && errno == EAGAIN) return 1;
    return -1;
  }
  return 0;
}

static void out_pump(void) {
  atomic_store(&gPumpScheduled, false);
  if (atomic_load(&gOutClosed)) return;
  os_unfair_lock_lock(&gOutLock);
  int r = out_write_locked();
  os_unfair_lock_unlock(&gOutLock);
  if (r < 0) {
    atomic_store(&gOutClosed, true);
    dispatch_async(gCtlQ, ^{ helper_exit(SIM_EXIT_OK, "stdin_closed", @"The parent stopped reading."); });
    return;
  }
  if (r == 1 && !gWriteSrcOn) {
    gWriteSrcOn = true;
    dispatch_resume(gWriteSrc);
  } else if (r == 0 && gWriteSrcOn) {
    gWriteSrcOn = false;
    dispatch_suspend(gWriteSrc);
  }
  if (r == 0) cap_tick_soon();  // the pipe guard may have held a frame back
}

void out_frame(uint8_t type, uint8_t flags, uint32_t id, const void *head, size_t hlen, const void *body, size_t blen) {
  size_t blenAll = hlen + blen;
  if (blenAll > SIM_MAX_OUT_BODY) {
    LOGE("dropped an outgoing frame of type 0x%02x: %zu bytes is over the limit", type, blenAll);
    return;
  }
  if (atomic_load(&gOutOverflow)) return;  // ending: nothing more is queued
  OutBuf *b = malloc(sizeof(OutBuf) + SIM_HEADER + blenAll);
  if (!b) return;
  b->next = NULL;
  b->off = 0;
  b->len = SIM_HEADER + blenAll;
  wr32(b->data, (uint32_t)(SIM_LEN_MIN + blenAll));
  b->data[4] = type;
  b->data[5] = flags;
  wr16(b->data + 6, 0);
  wr32(b->data + 8, id);
  if (hlen) memcpy(b->data + SIM_HEADER, head, hlen);
  if (blen) memcpy(b->data + SIM_HEADER + hlen, body, blen);
  os_unfair_lock_lock(&gOutLock);
  if (!gHead) atomic_store(&gLastProgressMs, (uint64_t)mono_ms());
  if (gTail) gTail->next = b;
  else gHead = b;
  gTail = b;
  size_t q = atomic_fetch_add(&gQueued, b->len) + b->len;
  os_unfair_lock_unlock(&gOutLock);
  // The once-a-second check ends the helper when the parent stops reading.
  // A flood of small replies can outrun that check, so the queue also has a
  // hard bound here: the limit plus one largest frame, then end at once.
  if (q > (size_t)SIM_OUT_STALL_BYTES + SIM_MAX_OUT_BODY && !atomic_exchange(&gOutOverflow, true)) {
    LOGE("the parent stopped reading: %zu bytes waiting", q);
    dispatch_async(gCtlQ, ^{ helper_exit(SIM_EXIT_INTERNAL, "parent_stalled", @"The parent stopped reading the helper's output."); });
    return;
  }
  if (!atomic_exchange(&gPumpScheduled, true)) dispatch_async(gOutQ, ^{ out_pump(); });
}

static NSData *json_bytes(id obj) {
  if (!obj) return [NSData data];
  NSError *e = nil;
  NSData *d = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&e];
  if (!d) {
    LOGE("couldn't make JSON: %s", e.localizedDescription.UTF8String);
    return [@"{}" dataUsingEncoding:NSUTF8StringEncoding];
  }
  return d;
}

void out_json(uint8_t type, uint32_t rid, id obj) {
  NSData *d = json_bytes(obj);
  out_frame(type, 0, rid, NULL, 0, d.bytes, d.length);
}

void out_ok(uint32_t rid, id obj) {
  if (obj) out_json(SIM_T_OK, rid, obj);
  else out_frame(SIM_T_OK, 0, rid, NULL, 0, NULL, 0);
}

void out_error(uint32_t id, uint16_t code, uint8_t about, const char *fmt, ...) {
  char text[SIM_ERROR_TEXT_MAX + 1];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(text, sizeof text, fmt, ap);
  va_end(ap);
  size_t tl = strlen(text);
  if (tl == SIM_ERROR_TEXT_MAX) {  // cut short: never end inside a UTF-8 character
    while (tl > 0 && (text[tl - 1] & 0xC0) == 0x80) tl--;
    if (tl > 0 && (text[tl - 1] & 0x80)) tl--;
  }
  uint8_t head[4];
  wr16(head, code);
  head[2] = about;
  head[3] = 0;
  out_frame(SIM_T_ERROR, 0, id, head, 4, text, tl);
}

void out_event_warn(const char *code, NSString *text) {
  out_json(SIM_T_EVENT, 0, @{@"event" : @"warn", @"code" : @(code), @"text" : text ?: @""});
}

void out_check_stall(void) {
  size_t q = atomic_load(&gQueued);
  if (q == 0) return;
  uint64_t idle = (uint64_t)mono_ms() - atomic_load(&gLastProgressMs);
  if (q > SIM_OUT_STALL_BYTES || idle > SIM_OUT_STALL_MS) {
    LOGE("the parent stopped reading: %zu bytes waiting, nothing written for %llu ms", q, idle);
    helper_exit(SIM_EXIT_INTERNAL, "parent_stalled", @"The parent stopped reading the helper's output.");
  }
}

void out_flush(int ms) {
  if (atomic_load(&gOutClosed)) return;
  double end = mono_ms() + ms;
  os_unfair_lock_lock(&gOutLock);
  for (;;) {
    int r = out_write_locked();
    if (r <= 0) break;
    double left = end - mono_ms();
    if (left <= 0) break;
    struct pollfd p = {.fd = 1, .events = POLLOUT};
    poll(&p, 1, (int)left + 1);
  }
  os_unfair_lock_unlock(&gOutLock);
}

void out_json_now(uint8_t type, id obj) {
  NSData *d = json_bytes(obj);
  uint8_t h[SIM_HEADER];
  wr32(h, (uint32_t)(SIM_LEN_MIN + d.length));
  h[4] = type;
  h[5] = 0;
  wr16(h + 6, 0);
  wr32(h + 8, 0);
  const uint8_t *parts[2] = {h, d.bytes};
  size_t lens[2] = {SIM_HEADER, d.length};
  for (int i = 0; i < 2; i++) {
    size_t off = 0;
    while (off < lens[i]) {
      ssize_t n = write(1, parts[i] + off, lens[i] - off);
      if (n > 0) off += (size_t)n;
      else if (n < 0 && (errno == EINTR || errno == EAGAIN)) {
        struct pollfd p = {.fd = 1, .events = POLLOUT};
        poll(&p, 1, 100);
      } else
        return;
    }
  }
}

// ---------- stdin ----------

#define IN_CAP (SIM_HEADER + SIM_MAX_IN_BODY + 65536)
static uint8_t *gIn;
static size_t gInUsed;
static dispatch_source_t gReadSrc;

void in_start(FrameHandler handler) {
  gIn = malloc(IN_CAP);
  int fl = fcntl(0, F_GETFL);
  fcntl(0, F_SETFL, fl | O_NONBLOCK);
  gReadSrc = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, 0, 0, gCtlQ);
  dispatch_source_set_event_handler(gReadSrc, ^{
    for (;;) {
      if (gInUsed == IN_CAP) break;  // cannot happen: frames are consumed below
      ssize_t n = read(0, gIn + gInUsed, IN_CAP - gInUsed);
      if (n == 0) helper_exit(SIM_EXIT_OK, "stdin_closed", @"The parent closed the helper's input.");
      if (n < 0) {
        if (errno == EINTR) continue;
        if (errno == EAGAIN) break;
        helper_exit(SIM_EXIT_OK, "stdin_closed", @"The helper's input failed.");
      }
      gInUsed += (size_t)n;
      size_t off = 0;
      while (gInUsed - off >= 4) {
        uint32_t len = rd32(gIn + off);
        if (len < SIM_LEN_MIN || len > SIM_LEN_MIN + SIM_MAX_IN_BODY) {
          LOGE("bad frame length %u: the stream can't be read any further", len);
          out_error(0, SIM_E_BAD_LENGTH, 0, "frame length %u is outside 8..%d", len, SIM_LEN_MIN + SIM_MAX_IN_BODY);
          helper_exit(SIM_EXIT_PROTOCOL, "protocol", @"The helper got a frame with a bad length.");
        }
        if (gInUsed - off < 4 + (size_t)len) break;
        const uint8_t *f = gIn + off;
        handler(f[4], f[5], rd16(f + 6), rd32(f + 8), f + SIM_HEADER, len - SIM_LEN_MIN);
        off += 4 + len;
      }
      if (off) {
        memmove(gIn, gIn + off, gInUsed - off);
        gInUsed -= off;
      }
    }
  });
  dispatch_resume(gReadSrc);
}
