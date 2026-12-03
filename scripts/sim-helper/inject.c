// Runs INSIDE a simulator (xcrun simctl spawn) and hands touches, buttons and
// keys to its input system. Newer simulator systems (the iPhone Duo's) switch
// the classic host-side route off; their own touch services still take
// events from a process inside the simulator, as long as each event names
// the service of the screen it is for.
//
// Start:  inject --display <screen uniqueId>
// Answer: "ready\n" ("ready pose\n" when it can also set the pose and turn),
//         or "none\n" and exit 3 when this system has no such service (the
//         classic route is the right one then).
// Lines:  t d|m|u <x 0..1> <y 0..1>     touch down, move, up
//         k <usage page> <usage> 0|1    key or button up/down
//         h <degrees 0..180>            the hinge of a foldable
//         o l|r                         the device a quarter turn left or right
// End of input lifts a finger left down and exits.
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct __IOHIDEvent *Event;
typedef struct __IOHIDEventSystemClient *Client;
typedef struct __IOHIDServiceClient *Service;
Client IOHIDEventSystemClientCreate(CFAllocatorRef);
CFArrayRef IOHIDEventSystemClientCopyServices(Client);
void IOHIDEventSystemClientDispatchEvent(Client, Event);
CFTypeRef IOHIDServiceClientCopyProperty(Service, CFStringRef);
CFTypeRef IOHIDServiceClientGetRegistryID(Service);
Event IOHIDEventCreateDigitizerEvent(CFAllocatorRef, uint64_t, uint32_t, uint32_t, uint32_t, uint32_t, uint32_t,
                                     double, double, double, double, double, Boolean, Boolean, uint32_t);
Event IOHIDEventCreateDigitizerFingerEvent(CFAllocatorRef, uint64_t, uint32_t, uint32_t, uint32_t, double, double,
                                           double, double, double, Boolean, Boolean, uint32_t);
Event IOHIDEventCreateKeyboardEvent(CFAllocatorRef, uint64_t, uint32_t, uint32_t, Boolean, uint32_t);
void IOHIDEventAppendEvent(Event, Event, uint32_t);
void IOHIDEventSetIntegerValue(Event, uint32_t, long);
void IOHIDEventSetSenderID(Event, uint64_t);
Event IOHIDEventCreateVendorDefinedEvent(CFAllocatorRef, uint64_t, uint32_t, uint32_t, uint32_t, const uint8_t *,
                                         CFIndex, uint32_t);

// Xcode's Device Hub sets a simulator's pose and turn with a vendor message
// to this service: a small keyed list (see control() below). The turn only
// shows in an app that turns; the home screen of a closed foldable stays put.
#define CONTROL_PAGE 0xFF61
#define CONTROL_USAGE 0x5B

#define HAND 3                    // kIOHIDDigitizerTransducerTypeHand
#define MASK_RANGE_TOUCH 0x3      // range | touch
#define MASK_POSITION 0x4
#define FIELD_DISPLAY_INTEGRATED 0xB0019

static Client gClient;
static const char *gDisplay;
static uint64_t gTouch, gButtons, gControl, gFoundAt;
static int gTurn = -1;  // quarter turns clockwise last sent; -1 before the first
static int gDown;
static double gX, gY;

static long number(Service s, CFStringRef key) {
  long v = -1;
  CFTypeRef p = IOHIDServiceClientCopyProperty(s, key);
  if (p && CFGetTypeID(p) == CFNumberGetTypeID()) CFNumberGetValue(p, kCFNumberLongType, &v);
  if (p) CFRelease(p);
  return v;
}

static int same(Service s, CFStringRef key, CFStringRef want) {
  CFTypeRef p = IOHIDServiceClientCopyProperty(s, key);
  int ok = p && CFGetTypeID(p) == CFStringGetTypeID() &&
           CFStringCompare(p, want, kCFCompareCaseInsensitive) == kCFCompareEqualTo;
  if (p) CFRelease(p);
  return ok;
}

static uint64_t now_ms(void) {
  static mach_timebase_info_data_t tb;
  if (!tb.denom) mach_timebase_info(&tb);
  return mach_absolute_time() * tb.numer / tb.denom / 1000000;
}

// The services get new ids when the simulator's input system restarts, so
// they are looked up again before a touch or key when the last look is old.
static void find_services(void) {
  CFStringRef want = CFStringCreateWithCString(NULL, gDisplay, kCFStringEncodingUTF8);
  CFArrayRef all = IOHIDEventSystemClientCopyServices(gClient);
  uint64_t touch = 0, buttons = 0, control = 0;
  for (CFIndex i = 0; all && want && i < CFArrayGetCount(all); i++) {
    Service s = (Service)CFArrayGetValueAtIndex(all, i);
    if (!same(s, CFSTR("Transport"), CFSTR("CoreDevice"))) continue;
    long page = number(s, CFSTR("PrimaryUsagePage")), usage = number(s, CFSTR("PrimaryUsage"));
    uint64_t id = 0;
    CFTypeRef r = IOHIDServiceClientGetRegistryID(s);
    if (r && CFGetTypeID(r) == CFNumberGetTypeID()) CFNumberGetValue(r, kCFNumberSInt64Type, &id);
    if (page == 0xD && usage == 0x4 && same(s, CFSTR("displayUUID"), want)) touch = id;
    if (page == 0xB && usage == 0x1) buttons = id;
    if (page == CONTROL_PAGE && usage == CONTROL_USAGE) control = id;
  }
  if (all) CFRelease(all);
  if (want) CFRelease(want);
  if (touch) gTouch = touch;
  if (buttons) gButtons = buttons;
  if (control) gControl = control;
  gFoundAt = now_ms();
}

static void refresh(void) {
  if (now_ms() - gFoundAt > 2000) find_services();
}

static void touch(double x, double y, int phase) {  // 0 down, 1 move, 2 up
  uint32_t mask = phase == 1 ? MASK_POSITION : MASK_RANGE_TOUCH;
  Boolean on = phase != 2;
  uint64_t now = mach_absolute_time();
  Event hand = IOHIDEventCreateDigitizerEvent(NULL, now, HAND, 0, 0, mask, 0, 0, 0, 0, 0, 0, 0, on, 0);
  Event finger = IOHIDEventCreateDigitizerFingerEvent(NULL, now, 1, 2, mask, x, y, 0, on ? 1.0 : 0.0, 0, on, on, 0);
  if (hand && finger) {
    IOHIDEventSetIntegerValue(hand, FIELD_DISPLAY_INTEGRATED, 1);
    IOHIDEventAppendEvent(hand, finger, 0);
    IOHIDEventSetSenderID(hand, gTouch);
    IOHIDEventSystemClientDispatchEvent(gClient, hand);
    gDown = on;
    gX = x;
    gY = y;
  }
  if (finger) CFRelease(finger);
  if (hand) CFRelease(hand);
}

static void key(uint32_t page, uint32_t usage, int down) {
  Event e = IOHIDEventCreateKeyboardEvent(NULL, mach_absolute_time(), page, usage, down != 0, 0);
  if (!e) return;
  if (gButtons) IOHIDEventSetSenderID(e, gButtons);
  IOHIDEventSystemClientDispatchEvent(gClient, e);
  CFRelease(e);
}

// One entry of the keyed list: a length (3 bytes) and a kind, then the bytes
// padded to four. The last entry of a list has the kind's top bit set.
static size_t put(uint8_t *out, uint8_t kind, const void *bytes, size_t len, size_t lenField) {
  out[0] = lenField & 0xFF;
  out[1] = (lenField >> 8) & 0xFF;
  out[2] = (lenField >> 16) & 0xFF;
  out[3] = kind;
  memcpy(out + 4, bytes, len);
  size_t padded = (len + 3) & ~(size_t)3;
  memset(out + 4 + len, 0, padded - len);
  return 4 + padded;
}

static size_t put_key(uint8_t *out, const char *key) { return put(out, 0x08, key, strlen(key) + 1, strlen(key) + 1); }

static size_t put_text(uint8_t *out, const char *text, int last) {
  return put(out, last ? 0x89 : 0x09, text, strlen(text), strlen(text));
}

// {value, provider, source, type}: a number for the hinge ("range") or a
// word for the turn ("enum"), exactly as Device Hub writes them.
static void control(const char *source, const char *type, const char *word, double number) {
  static const uint8_t HEAD[8] = {0xD3, 0, 0, 0, 4, 0, 0, 0x81};
  uint8_t m[256];
  size_t n = sizeof HEAD;
  memcpy(m, HEAD, n);
  n += put_key(m + n, "value");
  if (word) n += put_text(m + n, word, 0);
  else n += put(m + n, 0x04, &number, sizeof number, 0x3F);
  n += put_key(m + n, "provider");
  n += put_text(m + n, "com.apple.Virtualization.VirtualMachines", 0);
  n += put_key(m + n, "source");
  n += put_text(m + n, source, 0);
  n += put_key(m + n, "type");
  n += put_text(m + n, type, 1);
  Event e = IOHIDEventCreateVendorDefinedEvent(NULL, mach_absolute_time(), CONTROL_PAGE, CONTROL_USAGE, 0, m, (CFIndex)n, 0);
  if (!e) return;
  IOHIDEventSetSenderID(e, gControl);
  IOHIDEventSystemClientDispatchEvent(gClient, e);
  CFRelease(e);
}

// Quarter turns clockwise the device is at now, as the simulator knows it;
// -1 when it can't be asked.
static int turn_now(void) {
  static int (*get)(void);
  static int looked;
  if (!looked) {
    looked = 1;
    void *h = dlopen("/System/Library/PrivateFrameworks/BackBoardServices.framework/BackBoardServices", RTLD_LAZY);
    if (h) get = (int (*)(void))dlsym(h, "BKHIDServicesGetNonFlatDeviceOrientation");
  }
  switch (get ? get() : 0) {  // UIDeviceOrientation
    case 1: return 0;  // portrait
    case 4: return 1;  // landscape right
    case 2: return 2;  // upside down
    case 3: return 3;  // landscape left
    default: return -1;
  }
}

static void turn(int by) {
  // An iPhone has no upside-down, so a turn past a side goes on to the other.
  static const char *const WORD[4] = {"portrait", "landscape-right", NULL, "landscape-left"};
  int at = turn_now();
  if (at < 0) at = gTurn < 0 ? 0 : gTurn;
  gTurn = (at + by + 4) % 4;
  if (!WORD[gTurn]) gTurn = (gTurn + by + 4) % 4;
  control("orientation-picker-control", "enum", WORD[gTurn], 0);
}

static double unit(double v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

int main(int argc, char **argv) {
  if (argc != 3 || strcmp(argv[1], "--display") || strlen(argv[2]) != 36) return 2;
  setvbuf(stdout, NULL, _IONBF, 0);
  gDisplay = argv[2];
  gClient = IOHIDEventSystemClientCreate(NULL);
  if (gClient) find_services();
  if (!gTouch) {
    fputs("none\n", stdout);
    return 3;
  }
  fputs(gControl ? "ready pose\n" : "ready\n", stdout);
  char line[96];
  while (fgets(line, sizeof line, stdin)) {
    char what = 0, phase = 0;
    double x = 0, y = 0;
    unsigned page = 0, usage = 0, down = 0;
    double degrees = 0;
    char side = 0;
    if (sscanf(line, "%c %c %lf %lf", &what, &phase, &x, &y) == 4 && what == 't' &&
        (phase == 'd' || phase == 'm' || phase == 'u')) {
      if (phase == 'm' && !gDown) continue;
      if (phase == 'd') refresh();
      touch(unit(x), unit(y), phase == 'd' ? 0 : phase == 'm' ? 1 : 2);
    } else if (sscanf(line, "k %x %x %u", &page, &usage, &down) == 3 && page <= 0xFFFF && usage <= 0xFFFF) {
      if (down) refresh();
      key(page, usage, down);
    } else if (gControl && sscanf(line, "h %lf", &degrees) == 1 && degrees >= 0 && degrees <= 180) {
      refresh();
      control("hinge-slider-control", "range", NULL, degrees);
    } else if (gControl && sscanf(line, "o %c", &side) == 1 && (side == 'l' || side == 'r')) {
      refresh();
      turn(side == 'r' ? 1 : -1);
    }
  }
  if (gDown) touch(gX, gY, 2);
  return 0;
}
