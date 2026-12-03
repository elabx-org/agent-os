// Runs INSIDE a simulator (xcrun simctl spawn) and hands touches, buttons and
// keys to its input system. Newer simulator systems (the iPhone Duo's) switch
// the classic host-side route off; their own touch services still take
// events from a process inside the simulator, as long as each event names
// the service of the screen it is for.
//
// Start:  inject --display <screen uniqueId>
// Answer: "ready\n", or "none\n" and exit 3 when this system has no such
//         service (the classic route is the right one then).
// Lines:  t d|m|u <x 0..1> <y 0..1>     touch down, move, up
//         k <usage page> <usage> 0|1    key or button up/down
// End of input lifts a finger left down and exits.
#include <CoreFoundation/CoreFoundation.h>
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

#define HAND 3                    // kIOHIDDigitizerTransducerTypeHand
#define MASK_RANGE_TOUCH 0x3      // range | touch
#define MASK_POSITION 0x4
#define FIELD_DISPLAY_INTEGRATED 0xB0019

static Client gClient;
static const char *gDisplay;
static uint64_t gTouch, gButtons, gFoundAt;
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
  uint64_t touch = 0, buttons = 0;
  for (CFIndex i = 0; all && want && i < CFArrayGetCount(all); i++) {
    Service s = (Service)CFArrayGetValueAtIndex(all, i);
    if (!same(s, CFSTR("Transport"), CFSTR("CoreDevice"))) continue;
    long page = number(s, CFSTR("PrimaryUsagePage")), usage = number(s, CFSTR("PrimaryUsage"));
    uint64_t id = 0;
    CFTypeRef r = IOHIDServiceClientGetRegistryID(s);
    if (r && CFGetTypeID(r) == CFNumberGetTypeID()) CFNumberGetValue(r, kCFNumberSInt64Type, &id);
    if (page == 0xD && usage == 0x4 && same(s, CFSTR("displayUUID"), want)) touch = id;
    if (page == 0xB && usage == 0x1) buttons = id;
  }
  if (all) CFRelease(all);
  if (want) CFRelease(want);
  if (touch) gTouch = touch;
  if (buttons) gButtons = buttons;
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
  fputs("ready\n", stdout);
  char line[96];
  while (fgets(line, sizeof line, stdin)) {
    char what = 0, phase = 0;
    double x = 0, y = 0;
    unsigned page = 0, usage = 0, down = 0;
    if (sscanf(line, "%c %c %lf %lf", &what, &phase, &x, &y) == 4 && what == 't' &&
        (phase == 'd' || phase == 'm' || phase == 'u')) {
      if (phase == 'm' && !gDown) continue;
      if (phase == 'd') refresh();
      touch(unit(x), unit(y), phase == 'd' ? 0 : phase == 'm' ? 1 : 2);
    } else if (sscanf(line, "k %x %x %u", &page, &usage, &down) == 3 && page <= 0xFFFF && usage <= 0xFFFF) {
      if (down) refresh();
      key(page, usage, down);
    }
  }
  if (gDown) touch(gX, gY, 2);
  return 0;
}
