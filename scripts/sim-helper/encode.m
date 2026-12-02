// Screen out: the capture tick, H.264 through VideoToolbox, the JPEG stream
// and stills.
//
// The rule: encode only when the screen changed and the reader has room
// (the ack window). Frames are skipped before encoding, never dropped after
// it, so the H.264 chain never breaks and the next frame is always the
// newest picture. Everything here runs on gCapQ unless it says otherwise.
#import "common.h"
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>
#include <os/lock.h>

// ---------- state (gCapQ only) ----------

static SimConfig C;
static bool C_have;

// the surface
static IOSurfaceRef S_surf;
static CVPixelBufferRef S_src;
static size_t S_w, S_h;
static bool S_registered;
static NSUUID *S_cbid;
static double S_nilSince = -1;
static _Atomic bool S_noSurface;  // read by the device poll on gCtlQ
static bool S_nilWarned;
static bool S_nilPolling;
static uint32_t S_seenSeed;
static dispatch_source_t S_seedTimer;

// H.264
static VTCompressionSessionRef V_s;
static VTPixelTransferSessionRef V_xfer;
static int V_w, V_h, V_kind;  // V_kind: SIM_ENC_HARDWARE / LOWLATENCY / SOFTWARE
static uint8_t V_choice;      // the CONFIG choice the session was made for
static bool V_bgra, V_hw;
static NSString *V_id;
static uint32_t V_gen;
static bool V_busy;
static uint32_t V_seqSent, V_acked;
static double V_lastEncMs = -1e9;
static double V_nextDue;  // the fps cap: the earliest time the next frame may go
static uint32_t V_lastEncSeed;
static bool V_wantKey, V_keyForced;
static bool V_needConfig;
static NSString *V_codec;
static bool V_tickScheduled;
static uint32_t V_changes;  // screen changes since the last encode
static uint32_t V_countWin, V_countFps;
static int V_refineLeft;
static bool V_refineScheduled;
static double V_lastForcedMs = -1e9;
static bool V_keyPending;  // a forced key frame waiting for the 500 ms limit
static bool V_failed;  // no H.264 encoder works

// JPEG stream
static CVPixelBufferPoolRef J_pool;
static int J_w, J_h;
static bool J_busy;
static uint32_t J_seqSent, J_acked;
static double J_lastMs = -1e9;
static double J_nextDue;
static uint32_t J_lastSeed;
static bool J_force, J_needConfig, J_tickScheduled;
static uint32_t J_changes;

// stats
static uint64_t st_framesRead, st_encoded, st_skippedWindow, st_skippedFps, st_encoderDrops, st_keyFrames,
    st_refineFrames, st_jpegFrames, st_badAcks;
#define RING 120
static double st_copy[RING], st_enc[RING];
static int st_ringN, st_ringI;

// stills (gCtlQ for busy and rate; the work runs on gJpgQ)
static _Atomic bool gStillBusy;
static double gStillTimes[SIM_STILL_PER_SECOND];
static int gStillIdx;

static void v_tick(void);
static void j_tick(void);
static void tick_all(void) {
  v_tick();
  j_tick();
}

void cap_tick_soon(void) {
  dispatch_async(gCapQ, ^{
    if (C_have && (C.h264 || C.jpeg)) tick_all();
  });
}

static void s_refresh(void);
void cap_init(void) {
  VTPixelTransferSessionCreate(NULL, &V_xfer);
  dispatch_sync(gCapQ, ^{ s_refresh(); });
}

// ---------- sizes ----------

static void scaled(size_t sw, size_t sh, int maxLong, int *w, int *h) {
  size_t L = sw > sh ? sw : sh;
  double s = (maxLong == 0 || (size_t)maxLong >= L) ? 1.0 : (double)maxLong / (double)L;
  int ww = ((int)lround((double)sw * s)) & ~1, hh = ((int)lround((double)sh * s)) & ~1;
  *w = ww < 2 ? 2 : ww;
  *h = hh < 2 ? 2 : hh;
}

// ---------- images ----------

static void tag709(CVPixelBufferRef pb) {
  CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2,
                        kCVAttachmentMode_ShouldPropagate);
  CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2,
                        kCVAttachmentMode_ShouldPropagate);
  CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2,
                        kCVAttachmentMode_ShouldPropagate);
}

static CVPixelBufferRef bgra_buffer(int w, int h) {
  CVPixelBufferRef pb = NULL;
  NSDictionary *a = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
  CVPixelBufferCreate(NULL, (size_t)w, (size_t)h, kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)a, &pb);
  return pb;
}

// PNG when quality < 0, else JPEG at quality 0..1. Any queue.
static NSData *image_data(CVPixelBufferRef pb, double quality) {
  NSMutableData *out = [NSMutableData data];
  CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
  size_t w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), bpr = CVPixelBufferGetBytesPerRow(pb);
  CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef c = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(pb), w, h, 8, bpr, cs,
                                         kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
  CGImageRef img = c ? CGBitmapContextCreateImage(c) : NULL;
  if (img) {
    CGImageDestinationRef d = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out,
                                                               quality < 0 ? CFSTR("public.png") : CFSTR("public.jpeg"), 1, NULL);
    if (d) {
      NSDictionary *props = quality < 0 ? @{} : @{(id)kCGImageDestinationLossyCompressionQuality : @(quality)};
      CGImageDestinationAddImage(d, img, (__bridge CFDictionaryRef)props);
      if (!CGImageDestinationFinalize(d)) out = nil;
      CFRelease(d);
    } else {
      out = nil;
    }
    CGImageRelease(img);
  } else {
    out = nil;
  }
  if (c) CGContextRelease(c);
  CGColorSpaceRelease(cs);
  CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
  return out;
}

// Frames are due on a fixed grid of 1000/fps ms, so a source that runs at
// the cap is not halved by jitter; after a pause the grid starts again.
static double next_due(double due, double now, double iv) { return now - due > iv ? now + iv : due + iv; }

static void video_header(uint8_t *h, uint32_t seq, uint8_t flags, uint32_t skipped, uint64_t captureUs, uint64_t encodeUs,
                         int w, int hh) {
  wr32(h, seq);
  h[4] = flags;
  h[5] = 0;
  wr16(h + 6, skipped > 65535 ? 65535 : (uint16_t)skipped);
  wr64(h + 8, captureUs);
  wr32(h + 16, encodeUs > 0xffffffffu ? 0xffffffffu : (uint32_t)encodeUs);
  wr16(h + 20, (uint16_t)w);
  wr16(h + 22, (uint16_t)hh);
}

// ---------- H.264 ----------

typedef struct {
  uint32_t gen;
  uint64_t captureUs;
  double copyMs, submitMs;
  uint8_t flags;
  uint32_t skipped;
} FrameInfo;

static void v_output(FrameInfo *fi, NSData *au, bool key, NSString *codec, uint64_t doneUs);

static void vt_out(void *ref, void *frameRef, OSStatus st, VTEncodeInfoFlags flags, CMSampleBufferRef sb) {
  FrameInfo *fi = frameRef;
  NSData *au = nil;
  bool key = false;
  NSString *codec = nil;
  if (st == noErr && sb && !(flags & kVTEncodeInfo_FrameDropped) && CMSampleBufferDataIsReady(sb)) {
    CMBlockBufferRef bb = CMSampleBufferGetDataBuffer(sb);
    CMFormatDescriptionRef fd = CMSampleBufferGetFormatDescription(sb);
    size_t len = 0, atOff = 0;
    char *p = NULL;
    NSMutableData *copy = nil;
    // The pointer is only good for the first contiguous piece (atOff bytes);
    // a buffer in pieces is copied out whole first.
    if (bb && CMBlockBufferGetDataPointer(bb, 0, &atOff, &len, &p) == kCMBlockBufferNoErr && p && atOff < len) {
      copy = [NSMutableData dataWithLength:len];
      if (CMBlockBufferCopyDataBytes(bb, 0, len, copy.mutableBytes) == kCMBlockBufferNoErr) p = copy.mutableBytes;
      else p = NULL;
    }
    if (bb && fd && p && len) {
      CFArrayRef att = CMSampleBufferGetSampleAttachmentsArray(sb, false);
      key = !(att && CFArrayGetCount(att) &&
              CFDictionaryContainsKey(CFArrayGetValueAtIndex(att, 0), kCMSampleAttachmentKey_NotSync));
      NSMutableData *m = [NSMutableData dataWithCapacity:len + 64];
      static const uint8_t sc[4] = {0, 0, 0, 1};
      if (key) {
        size_t n = 0;
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, 0, NULL, NULL, &n, NULL);
        for (size_t i = 0; i < n; i++) {
          const uint8_t *ps = NULL;
          size_t psl = 0;
          if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, i, &ps, &psl, NULL, NULL) != noErr) continue;
          [m appendBytes:sc length:4];
          [m appendBytes:ps length:psl];
          if (i == 0 && psl >= 4) codec = [NSString stringWithFormat:@"avc1.%02x%02x%02x", ps[1], ps[2], ps[3]];
        }
      }
      // AVCC (4-byte lengths) to Annex B, checking every length.
      bool ok = true;
      for (size_t off = 0; off < len;) {
        if (len - off < 4) { ok = false; break; }
        uint32_t be;
        memcpy(&be, p + off, 4);  // lengths sit at any offset: never read through a uint32_t pointer
        uint32_t nl = CFSwapInt32BigToHost(be);
        if (nl == 0 || nl > len - off - 4) { ok = false; break; }
        [m appendBytes:sc length:4];
        [m appendBytes:p + off + 4 length:nl];
        off += 4 + nl;
      }
      if (ok) au = m;
    }
  }
  uint64_t doneUs = mono_us();
  dispatch_async(gCapQ, ^{
    v_output(fi, au, key, codec, doneUs);
    free(fi);
  });
}

static void v_teardown(void) {
  if (V_s) {
    VTCompressionSessionInvalidate(V_s);
    CFRelease(V_s);
    V_s = NULL;
  }
  V_gen++;
  V_busy = false;
  V_id = nil;
  V_codec = nil;
}

static void v_set_rates(void) {
  if (!V_s) return;
  VTSessionSetProperty(V_s, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFNumberRef) @(C.bitrate));
  NSArray *limits = @[ @((double)C.bitrate / 8.0 * 1.5), @1.0 ];
  VTSessionSetProperty(V_s, kVTCompressionPropertyKey_DataRateLimits, (__bridge CFArrayRef)limits);
  VTSessionSetProperty(V_s, kVTCompressionPropertyKey_ExpectedFrameRate, (__bridge CFNumberRef) @(C.maxFps));
  if (C.keyIntervalS)
    VTSessionSetProperty(V_s, kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
                         (__bridge CFNumberRef) @(C.keyIntervalS));
}

static VTCompressionSessionRef v_make(int w, int h, int kind, bool bgra) {
  NSDictionary *spec;
  if (kind == SIM_ENC_HARDWARE)
    spec = @{(id)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder : @YES};
  else if (kind == SIM_ENC_LOWLATENCY)
    spec = @{(id)kVTVideoEncoderSpecification_EnableLowLatencyRateControl : @YES};
  else
    spec = @{(id)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder : @NO};
  NSDictionary *src = @{
    (id)kCVPixelBufferPixelFormatTypeKey :
        @(bgra ? kCVPixelFormatType_32BGRA : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
    (id)kCVPixelBufferWidthKey : @(w),
    (id)kCVPixelBufferHeightKey : @(h),
    (id)kCVPixelBufferIOSurfacePropertiesKey : @{}
  };
  VTCompressionSessionRef s = NULL;
  OSStatus st = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, (__bridge CFDictionaryRef)spec,
                                           (__bridge CFDictionaryRef)src, NULL, vt_out, NULL, &s);
  if (st != noErr || !s) {
    LOGW("H.264 session (kind %d, %dx%d, %s) failed: %d", kind, w, h, bgra ? "BGRA" : "420v", (int)st);
    return NULL;
  }
  VTSessionSetProperty(s, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
  if (VTSessionSetProperty(s, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel))
    VTSessionSetProperty(s, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Baseline_AutoLevel);
  VTSessionSetProperty(s, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
  VTSessionSetProperty(s, kVTCompressionPropertyKey_MaxKeyFrameInterval, (__bridge CFNumberRef) @100000);
  VTSessionSetProperty(s, kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2);
  VTSessionSetProperty(s, kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2);
  VTSessionSetProperty(s, kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2);
  if (VTCompressionSessionPrepareToEncodeFrames(s) != noErr) {
    VTCompressionSessionInvalidate(s);
    CFRelease(s);
    return NULL;
  }
  return s;
}

// Builds the encoder for the current surface and config, trying the chosen
// kind first and then the ones after it.
static void v_build(void) {
  v_teardown();
  V_failed = false;
  if (!S_surf) return;
  scaled(S_w, S_h, C.maxLongSide, &V_w, &V_h);
  int first = C.encoder == SIM_ENC_AUTO ? SIM_ENC_HARDWARE : C.encoder;
  for (int k = first; k <= SIM_ENC_SOFTWARE && !V_s; k++) {
    for (int b = 0; b < 2 && !V_s; b++) {
      V_s = v_make(V_w, V_h, k, b == 1);
      if (V_s) {
        V_kind = k;
        V_bgra = b == 1;
      }
    }
    if (!V_s && k < SIM_ENC_SOFTWARE)
      out_event_warn("encoder_fallback",
                     [NSString stringWithFormat:@"The %s H.264 encoder isn't available; trying the next one.",
                                                k == SIM_ENC_HARDWARE ? "hardware" : "low-latency"]);
  }
  if (!V_s) {
    V_failed = true;
    LOGE("no H.264 encoder works for %dx%d", V_w, V_h);
    return;
  }
  V_choice = C.encoder;
  v_set_rates();
  CFBooleanRef hw = NULL;
  VTSessionCopyProperty(V_s, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, NULL, &hw);
  V_hw = hw == kCFBooleanTrue;
  if (hw) CFRelease(hw);
  CFStringRef eid = NULL;
  VTSessionCopyProperty(V_s, kVTCompressionPropertyKey_EncoderID, NULL, &eid);
  V_id = eid ? (__bridge_transfer NSString *)eid : nil;
  V_needConfig = true;
  V_wantKey = true;
  V_lastEncSeed = 0;
  V_refineLeft = 0;
  LOGI("H.264 %dx%d encoder %s hardware %d format %s", V_w, V_h, V_id.UTF8String ?: "?", V_hw, V_bgra ? "BGRA" : "420v");
}

static void v_encode(uint32_t seed, bool refine) {
  CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(V_s);
  CVPixelBufferRef dst = NULL;
  if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &dst) != kCVReturnSuccess || !dst) {
    LOGE("no buffer from the encoder's pool");
    return;
  }
  if (!V_bgra) tag709(dst);
  uint64_t capUs = mono_us();
  double t0 = mono_ms();
  OSStatus st = VTPixelTransferSessionTransferImage(V_xfer, S_src, dst);
  double t1 = mono_ms();
  if (st != noErr) {
    LOGE("copying the screen failed: %d", (int)st);
    CVPixelBufferRelease(dst);
    return;
  }
  FrameInfo *fi = calloc(1, sizeof(FrameInfo));
  fi->gen = V_gen;
  fi->captureUs = capUs;
  fi->copyMs = t1 - t0;
  fi->submitMs = t1;
  bool key = V_wantKey;
  fi->flags = (key ? SIM_VF_KEY : 0) | (refine ? SIM_VF_REFINE : 0) | (key && V_keyForced ? SIM_VF_FORCED : 0);
  fi->skipped = (!refine && V_changes > 1) ? V_changes - 1 : 0;
  NSDictionary *props = key ? @{(id)kVTEncodeFrameOptionKey_ForceKeyFrame : @YES} : nil;
  V_busy = true;
  V_lastEncSeed = seed;
  V_lastEncMs = t0;
  if (!refine) V_nextDue = next_due(V_nextDue, t0, 1000.0 / C.maxFps);
  if (!refine) V_changes = 0;
  VTEncodeInfoFlags info = 0;
  st = VTCompressionSessionEncodeFrame(V_s, dst, CMTimeMake((int64_t)capUs, 1000000), kCMTimeInvalid,
                                       (__bridge CFDictionaryRef)props, fi, &info);
  CVPixelBufferRelease(dst);
  if (st != noErr) {
    // The callback isn't called for a frame the session refused.
    V_busy = false;
    free(fi);
    st_encoderDrops++;
    LOGW("the encoder refused a frame: %d", (int)st);
    if (!V_bgra && st_encoded == 0) {
      LOGW("trying BGRA input");
      v_teardown();
      for (int k = V_kind; k <= SIM_ENC_SOFTWARE && !V_s; k++) {
        V_s = v_make(V_w, V_h, k, true);
        if (V_s) V_kind = k;
      }
      V_bgra = true;
      if (V_s) {
        v_set_rates();
        V_needConfig = V_wantKey = true;
      } else {
        V_failed = true;
      }
    }
    V_lastEncSeed = 0;
  }
}

static void schedule_v_tick(double atMs) {
  if (V_tickScheduled) return;
  V_tickScheduled = true;
  double d = atMs - mono_ms();
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((d > 0 ? d : 0) * 1e6)), gCapQ, ^{
    V_tickScheduled = false;
    v_tick();
  });
}

static void refine_due(uint32_t gen);
static void schedule_refine(double inMs) {
  if (V_refineScheduled || V_refineLeft <= 0) return;
  V_refineScheduled = true;
  uint32_t gen = V_gen;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(inMs * 1e6)), gCapQ, ^{
    V_refineScheduled = false;
    refine_due(gen);
  });
}

static bool window_full(uint32_t extra) { return V_seqSent - V_acked + (V_busy ? 1 : 0) >= (uint32_t)C.window + extra; }

static void refine_due(uint32_t gen) {
  if (gen != V_gen || !V_s || !S_surf || V_refineLeft <= 0 || !C.h264) return;
  uint32_t seed = IOSurfaceGetSeed(S_surf);
  if (seed != V_lastEncSeed) return;  // changed: the normal path takes it
  if (V_busy || window_full(0) || out_queued_bytes() > SIM_OUT_GUARD_BYTES || mono_ms() - V_lastEncMs < 150) {
    schedule_refine(200);
    return;
  }
  v_encode(seed, true);
}

static void v_tick(void) {
  if (!C_have || !C.h264 || !V_s || !S_surf || V_busy) return;
  uint32_t seed = IOSurfaceGetSeed(S_surf);
  bool changed = seed != V_lastEncSeed;
  if (!changed && !V_wantKey) return;
  if (window_full(V_keyForced ? 1 : 0)) {
    if (changed && seed != V_countWin) {
      st_skippedWindow++;
      V_countWin = seed;
    }
    return;  // the next ack ticks again
  }
  double now = mono_ms(), iv = 1000.0 / C.maxFps;
  (void)iv;
  if (!V_keyForced && now < V_nextDue - 2.0) {
    if (seed != V_countFps) {
      st_skippedFps++;
      V_countFps = seed;
    }
    schedule_v_tick(V_nextDue);  // trailing edge: the last picture always goes out
    return;
  }
  if (out_queued_bytes() > SIM_OUT_GUARD_BYTES) return;  // the writer ticks when it drains
  v_encode(seed, false);
}

static void v_output(FrameInfo *fi, NSData *au, bool key, NSString *codec, uint64_t doneUs) {
  if (fi->gen != V_gen) {
    tick_all();
    return;
  }
  V_busy = false;
  if (!au) {
    st_encoderDrops++;
    if (fi->flags & SIM_VF_KEY) V_wantKey = true;
    V_lastEncSeed = 0;  // encode the picture again
    v_tick();
    return;
  }
  if (V_needConfig) {
    if (codec) V_codec = codec;
    out_json(SIM_T_VIDEO_CONFIG, 0, @{
      @"stream" : @"h264",
      @"codec" : V_codec ?: @"avc1.42c01f",
      @"width" : @(V_w),
      @"height" : @(V_h),
      @"surfaceWidth" : @(S_w),
      @"surfaceHeight" : @(S_h),
      @"encoder" : V_id ?: (id)NSNull.null,
      @"hardware" : @(V_hw)
    });
    V_needConfig = false;
  } else if (codec) {
    V_codec = codec;
  }
  uint8_t flags = fi->flags & (SIM_VF_REFINE | SIM_VF_FORCED);
  if (key) {
    flags |= SIM_VF_KEY;
    V_wantKey = false;
    V_keyForced = false;
    st_keyFrames++;
  } else {
    flags &= (uint8_t)~SIM_VF_FORCED;
  }
  uint32_t seq = ++V_seqSent;
  uint8_t h[SIM_VIDEO_HEADER];
  video_header(h, seq, flags, fi->skipped, fi->captureUs, doneUs - fi->captureUs, V_w, V_h);
  out_frame(SIM_T_H264, 0, 0, h, sizeof h, au.bytes, au.length);
  st_encoded++;
  st_copy[st_ringI] = fi->copyMs;
  st_enc[st_ringI] = (double)doneUs / 1000.0 - fi->submitMs;
  st_ringI = (st_ringI + 1) % RING;
  if (st_ringN < RING) st_ringN++;
  if (fi->flags & SIM_VF_REFINE) {
    st_refineFrames++;
    V_refineLeft--;
    schedule_refine(200);
  } else {
    V_refineLeft = C.refine;
    schedule_refine(300);
  }
  v_tick();
}

// ---------- JPEG stream ----------

static void j_teardown(void) {
  if (J_pool) {
    CVPixelBufferPoolRelease(J_pool);
    J_pool = NULL;
  }
}

static void j_build(void) {
  j_teardown();
  if (!S_surf) return;
  scaled(S_w, S_h, C.jpegLongSide, &J_w, &J_h);
  NSDictionary *a = @{
    (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
    (id)kCVPixelBufferWidthKey : @(J_w),
    (id)kCVPixelBufferHeightKey : @(J_h),
    (id)kCVPixelBufferIOSurfacePropertiesKey : @{}
  };
  CVPixelBufferPoolCreate(NULL, NULL, (__bridge CFDictionaryRef)a, &J_pool);
  J_needConfig = true;
  J_force = true;
}

static void schedule_j_tick(double atMs) {
  if (J_tickScheduled) return;
  J_tickScheduled = true;
  double d = atMs - mono_ms();
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((d > 0 ? d : 0) * 1e6)), gCapQ, ^{
    J_tickScheduled = false;
    j_tick();
  });
}

static void j_tick(void) {
  if (!C_have || !C.jpeg || !J_pool || !S_surf || J_busy) return;
  uint32_t seed = IOSurfaceGetSeed(S_surf);
  if (seed == J_lastSeed && !J_force) return;
  if (J_seqSent - J_acked >= C.jpegWindow) return;
  double now = mono_ms(), iv = 1000.0 / C.jpegFps;
  if (!J_force && now < J_nextDue - 2.0) {
    schedule_j_tick(J_nextDue);
    return;
  }
  if (out_queued_bytes() > SIM_OUT_GUARD_BYTES) return;
  CVPixelBufferRef dst = NULL;
  if (CVPixelBufferPoolCreatePixelBuffer(NULL, J_pool, &dst) != kCVReturnSuccess || !dst) return;
  uint64_t capUs = mono_us();
  if (VTPixelTransferSessionTransferImage(V_xfer, S_src, dst) != noErr) {
    CVPixelBufferRelease(dst);
    return;
  }
  J_busy = true;
  J_force = false;
  J_lastSeed = seed;
  J_lastMs = now;
  J_nextDue = next_due(J_nextDue, now, iv);
  uint32_t skipped = J_changes > 1 ? J_changes - 1 : 0;
  J_changes = 0;
  double q = C.jpegQuality / 100.0;
  int w = J_w, h = J_h;
  dispatch_async(gJpgQ, ^{
    NSData *jpg = image_data(dst, q);
    CVPixelBufferRelease(dst);
    uint64_t doneUs = mono_us();
    dispatch_async(gCapQ, ^{
      J_busy = false;
      if (!jpg || w != J_w || h != J_h) {
        J_force = true;
        j_tick();
        return;
      }
      if (J_needConfig) {
        out_json(SIM_T_VIDEO_CONFIG, 0, @{
          @"stream" : @"jpeg",
          @"codec" : @"jpeg",
          @"width" : @(w),
          @"height" : @(h),
          @"surfaceWidth" : @(S_w),
          @"surfaceHeight" : @(S_h),
          @"encoder" : NSNull.null,
          @"hardware" : NSNull.null
        });
        J_needConfig = false;
      }
      uint8_t hd[SIM_VIDEO_HEADER];
      video_header(hd, ++J_seqSent, SIM_VF_KEY, skipped, capUs, doneUs - capUs, w, h);
      out_frame(SIM_T_JPEG, 0, 0, hd, sizeof hd, jpg.bytes, jpg.length);
      st_jpegFrames++;
      j_tick();
    });
  });
}

// ---------- the surface ----------

static void s_seed_check(void);
static void streams_rebuild(void) {
  if (C_have && C.h264) v_build();
  if (C_have && C.jpeg) j_build();
}

static void s_drop(void) {
  if (S_src) CVPixelBufferRelease(S_src);
  if (S_surf) CFRelease(S_surf);
  S_src = NULL;
  S_surf = NULL;
}

static void s_nil_poll(void);
// Reads the screen's surface again and rebuilds what depends on it when it
// changed (rotation, a new resolution, the display waking).
static void s_refresh(void) {
  IOSurfaceRef ns = dev_copy_surface();
  if (ns && S_surf && IOSurfaceGetID(ns) == IOSurfaceGetID(S_surf)) {
    CFRelease(ns);
    return;
  }
  if (ns && IOSurfaceGetPixelFormat(ns) != kCVPixelFormatType_32BGRA) {
    LOGW("the screen's pixel format changed; no picture");
    CFRelease(ns);
    ns = NULL;
  }
  if (!ns) {
    if (S_surf) {
      LOGW("the screen has no surface (asleep?)");
      s_drop();
      v_teardown();
      j_teardown();
    }
    if (S_nilSince < 0) S_nilSince = mono_ms();
    atomic_store(&S_noSurface, true);
    s_nil_poll();
    return;
  }
  bool first = S_w == 0;
  bool sized = IOSurfaceGetWidth(ns) != S_w || IOSurfaceGetHeight(ns) != S_h;
  bool wasNil = S_surf == NULL;
  s_drop();
  S_surf = ns;
  S_w = IOSurfaceGetWidth(ns);
  S_h = IOSurfaceGetHeight(ns);
  CVPixelBufferCreateWithIOSurface(NULL, S_surf, NULL, &S_src);
  S_nilSince = -1;
  atomic_store(&S_noSurface, false);
  S_nilWarned = false;
  if (sized && !first) out_json(SIM_T_EVENT, 0, @{@"event" : @"surface", @"width" : @(S_w), @"height" : @(S_h)});
  LOGI("screen surface %zux%zu%s", S_w, S_h, wasNil ? "" : " (swapped)");
  if (sized || wasNil || !V_s) streams_rebuild();
  else {
    V_wantKey = true;  // a new surface object: start a fresh chain
    J_force = true;
  }
  tick_all();
}

static void s_nil_poll(void) {
  if (S_nilPolling) return;
  S_nilPolling = true;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), gCapQ, ^{
    S_nilPolling = false;
    if (S_surf) return;
    if (!S_nilWarned && S_nilSince >= 0 && mono_ms() - S_nilSince > 10000) {
      S_nilWarned = true;
      out_event_warn("no_picture", @"The simulator's screen has shown nothing for 10 seconds.");
    }
    s_refresh();
  });
}

static void on_damage(void) {
  st_framesRead++;
  V_changes++;
  J_changes++;
  tick_all();
}

static void s_seed_check(void) {
  if (!S_surf) return;
  uint32_t seed = IOSurfaceGetSeed(S_surf);
  if (seed != S_seenSeed) {
    S_seenSeed = seed;
    if (seed != V_lastEncSeed || seed != J_lastSeed) tick_all();
  }
}

static void streams_on(void) {
  if (S_registered) return;
  S_cbid = [NSUUID UUID];
  S_registered = dev_register(
      S_cbid, ^{ dispatch_async(gCapQ, ^{ on_damage(); }); }, ^{ dispatch_async(gCapQ, ^{ s_refresh(); }); });
  // Safety net in case the callbacks stop: compare the seed every 250 ms.
  S_seedTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, gCapQ);
  dispatch_source_set_timer(S_seedTimer, dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), 250 * NSEC_PER_MSEC,
                            50 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(S_seedTimer, ^{ s_seed_check(); });
  dispatch_resume(S_seedTimer);
  LOGI("streaming on");
}

static void streams_off(void) {
  if (!S_registered) return;
  dev_unregister(S_cbid);
  S_registered = false;
  if (S_seedTimer) {
    dispatch_source_cancel(S_seedTimer);
    S_seedTimer = nil;
  }
  LOGI("streaming off");
}

// ---------- requests ----------

// A forced key frame (KEYFRAME, or CONFIG's forceKey) at most once per
// SIM_KEYFRAME_MIN_MS. Requests in between share one pending key that goes
// out when the limit allows. Returns whether this request was coalesced.
// gCapQ only.
static void key_force_now(void) {
  V_lastForcedMs = mono_ms();
  V_keyPending = false;
  V_wantKey = true;
  V_keyForced = true;
  J_force = true;
  tick_all();
}

static bool key_request(void) {
  double now = mono_ms();
  if (now - V_lastForcedMs >= SIM_KEYFRAME_MIN_MS && !V_keyPending) {
    key_force_now();
    return false;
  }
  if (!V_keyPending) {
    V_keyPending = true;
    double wait = V_lastForcedMs + SIM_KEYFRAME_MIN_MS - now;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((wait > 0 ? wait : 0) * 1e6)), gCapQ, ^{
      if (V_keyPending) key_force_now();
    });
  }
  return true;
}

// Applies one CONFIG (gCapQ).
static void apply_config(SimConfig c, uint32_t id) {
  SimConfig old = C;
  bool had = C_have;
  C = c;
  C_have = true;
  if (!S_surf) s_refresh();
  if (c.h264 || c.jpeg) streams_on();
  if (c.h264) {
    int w = 0, h = 0;
    if (S_surf) scaled(S_w, S_h, c.maxLongSide, &w, &h);
    if (!V_s || !had || w != V_w || h != V_h || c.encoder != V_choice) {
      v_build();
    } else {
      if (c.bitrate != old.bitrate || c.maxFps != old.maxFps || c.keyIntervalS != old.keyIntervalS) v_set_rates();
      if (c.forceKey) key_request();
    }
    if (V_failed) {
      C.h264 = false;
      out_error(id, SIM_E_NOT_SUPPORTED, SIM_T_CONFIG, "no H.264 encoder works on this Mac");
      tick_all();
      return;
    }
  } else if (V_s) {
    v_teardown();
  }
  if (c.jpeg) {
    int w = 0, h = 0;
    if (S_surf) scaled(S_w, S_h, c.jpegLongSide, &w, &h);
    if (!J_pool || w != J_w || h != J_h) j_build();
  } else {
    j_teardown();
  }
  if (!c.h264 && !c.jpeg) streams_off();
  out_ok(id, nil);
  tick_all();
}

// CONFIGs are coalesced: the newest waiting one is applied, at most once
// per SIM_CONFIG_MIN_MS, and one it replaced gets OK {"coalesced":true}
// at once. A flood of CONFIGs therefore never queues work on gCapQ.
static os_unfair_lock gCfgLock = OS_UNFAIR_LOCK_INIT;
static bool gCfgWaiting, gCfgScheduled;
static SimConfig gCfgNext;
static uint32_t gCfgNextId;
static double gCfgLastMs = -1e9;  // gCapQ

static void config_apply_due(void) {
  os_unfair_lock_lock(&gCfgLock);
  SimConfig c = gCfgNext;
  uint32_t id = gCfgNextId;
  bool have = gCfgWaiting;
  gCfgWaiting = false;
  gCfgScheduled = false;
  os_unfair_lock_unlock(&gCfgLock);
  if (!have) return;
  gCfgLastMs = mono_ms();
  apply_config(c, id);
}

void cap_configure(SimConfig c, uint32_t id) {
  // gCtlQ
  os_unfair_lock_lock(&gCfgLock);
  uint32_t replaced = gCfgWaiting ? gCfgNextId : 0;
  if (gCfgWaiting && gCfgNext.forceKey) c.forceKey = true;  // a wanted key isn't lost
  gCfgNext = c;
  gCfgNextId = id;
  gCfgWaiting = true;
  bool schedule = !gCfgScheduled;
  gCfgScheduled = true;
  os_unfair_lock_unlock(&gCfgLock);
  if (replaced) out_ok(replaced, @{@"coalesced" : @YES});
  if (!schedule) return;
  dispatch_async(gCapQ, ^{
    double wait = gCfgLastMs + SIM_CONFIG_MIN_MS - mono_ms();
    if (wait <= 0) {
      config_apply_due();
      return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * 1e6)), gCapQ, ^{ config_apply_due(); });
  });
}

void cap_keyframe(uint32_t id) {
  dispatch_async(gCapQ, ^{
    if (key_request()) out_ok(id, @{@"coalesced" : @YES});
    else out_ok(id, nil);
  });
}

void cap_ack(int stream, uint32_t seq) {
  dispatch_async(gCapQ, ^{
    uint32_t *sent = stream == SIM_STREAM_H264 ? &V_seqSent : &J_seqSent;
    uint32_t *acked = stream == SIM_STREAM_H264 ? &V_acked : &J_acked;
    if (seq > *sent || seq < *acked) {
      st_badAcks++;
      return;
    }
    *acked = seq;
    tick_all();
  });
}

void cap_still(uint32_t id, int format, int quality, int longSide) {
  // On gCtlQ: one at a time, at most SIM_STILL_PER_SECOND a second.
  double now = mono_ms();
  if (atomic_load(&gStillBusy)) {
    out_error(id, SIM_E_BUSY, SIM_T_STILL, "a still is already being made");
    return;
  }
  if (now - gStillTimes[gStillIdx] < 1000 && gStillTimes[gStillIdx] > 0) {
    out_error(id, SIM_E_RATE_LIMITED, SIM_T_STILL, "at most %d stills a second", SIM_STILL_PER_SECOND);
    return;
  }
  gStillTimes[gStillIdx] = now;
  gStillIdx = (gStillIdx + 1) % SIM_STILL_PER_SECOND;
  atomic_store(&gStillBusy, true);
  dispatch_async(gCapQ, ^{
    if (!S_surf) s_refresh();
    if (!S_surf) {
      atomic_store(&gStillBusy, false);
      out_error(id, SIM_E_DEVICE_NOT_READY, SIM_T_STILL, "the simulator's screen shows nothing now");
      return;
    }
    IOSurfaceRef surf = (IOSurfaceRef)CFRetain(S_surf);
    size_t sw = S_w, sh = S_h;
    dispatch_async(gJpgQ, ^{
      @autoreleasepool {
        int w, h;
        scaled(sw, sh, longSide, &w, &h);
        CVPixelBufferRef src = NULL, dst = bgra_buffer(w, h);
        CVPixelBufferCreateWithIOSurface(NULL, surf, NULL, &src);
        VTPixelTransferSessionRef x = NULL;
        VTPixelTransferSessionCreate(NULL, &x);
        uint64_t capUs = mono_us();
        OSStatus st = (src && dst && x) ? VTPixelTransferSessionTransferImage(x, src, dst) : -1;
        NSData *img = nil;
        int fmt = format;
        uint8_t flags = 0;
        if (st == noErr) {
          img = image_data(dst, format == SIM_STILL_PNG ? -1 : quality / 100.0);
          if (img && format == SIM_STILL_PNG && img.length > SIM_MAX_OUT_BODY - SIM_STILL_HEADER) {
            img = image_data(dst, 0.9);
            fmt = SIM_STILL_JPEG;
            flags = SIM_STILL_FELL_BACK;
          }
        }
        if (x) {
          VTPixelTransferSessionInvalidate(x);
          CFRelease(x);
        }
        if (src) CVPixelBufferRelease(src);
        if (dst) CVPixelBufferRelease(dst);
        CFRelease(surf);
        if (!img) {
          out_error(id, SIM_E_INTERNAL, SIM_T_STILL, "couldn't make the picture");
        } else if (img.length > SIM_MAX_OUT_BODY - SIM_STILL_HEADER) {
          out_error(id, SIM_E_TOO_LARGE, SIM_T_STILL, "the picture is over the size limit");
        } else {
          uint8_t hd[SIM_STILL_HEADER];
          wr16(hd, (uint16_t)w);
          wr16(hd + 2, (uint16_t)h);
          hd[4] = (uint8_t)fmt;
          hd[5] = flags;
          wr16(hd + 6, 0);
          wr64(hd + 8, capUs);
          out_frame(SIM_T_STILL_OUT, 0, id, hd, sizeof hd, img.bytes, img.length);
        }
        atomic_store(&gStillBusy, false);
      }
    });
  });
}

bool cap_no_surface(void) { return atomic_load(&S_noSurface); }

void cap_poll(void) {
  dispatch_async(gCapQ, ^{
    if (S_surf || !S_nilPolling) s_refresh();
  });
}

static double ring_avg(const double *r) {
  double s = 0;
  for (int i = 0; i < st_ringN; i++) s += r[i];
  return st_ringN ? s / st_ringN : 0;
}

static double ring_max(const double *r) {
  double m = 0;
  for (int i = 0; i < st_ringN; i++)
    if (r[i] > m) m = r[i];
  return m;
}

static double round2(double v) { return round(v * 100) / 100; }

void cap_status(NSMutableDictionary *d, void (^done)(void)) {
  dispatch_async(gCapQ, ^{
    d[@"framesRead"] = @(st_framesRead);
    d[@"encoded"] = @(st_encoded);
    d[@"skippedWindow"] = @(st_skippedWindow);
    d[@"skippedFps"] = @(st_skippedFps);
    d[@"encoderDrops"] = @(st_encoderDrops);
    d[@"keyFrames"] = @(st_keyFrames);
    d[@"refineFrames"] = @(st_refineFrames);
    d[@"jpegFrames"] = @(st_jpegFrames);
    d[@"inFlight"] = @{@"h264" : @(V_seqSent - V_acked), @"jpeg" : @(J_seqSent - J_acked)};
    d[@"window"] = @{@"h264" : @(C_have ? C.window : 0), @"jpeg" : @(C_have ? C.jpegWindow : 0)};
    d[@"encoder"] = V_id ?: (id)NSNull.null;
    d[@"hardware"] = V_s ? @(V_hw) : (id)NSNull.null;
    d[@"msPerFrame"] =
        @{@"copyAvg" : @(round2(ring_avg(st_copy))), @"encodeAvg" : @(round2(ring_avg(st_enc))), @"encodeMax" : @(round2(ring_max(st_enc)))};
    d[@"bitrate"] = @(C_have ? C.bitrate : 0);
    d[@"maxFps"] = @(C_have ? C.maxFps : 0);
    d[@"surface"] = S_surf ? @{@"width" : @(S_w), @"height" : @(S_h), @"seed" : @(IOSurfaceGetSeed(S_surf))} : (id)NSNull.null;
    d[@"stream"] = V_s ? @{@"width" : @(V_w), @"height" : @(V_h), @"codec" : V_codec ?: @""} : (id)NSNull.null;
    d[@"badAcks"] = @(st_badAcks);
    done();
  });
}

NSArray<NSString *> *cap_h264_encoders(void) { return @[ @"hardware", @"lowlatency", @"software" ]; }
