// The AgentOS simulator helper's wire protocol, version 1.
// Every constant here is mirrored by lib/sim/wire.ts, and
// tests/unit/sim-wire-sync.test.ts checks that the two agree.
//
// Frame (both directions, every integer little-endian):
//   u32 len | u8 type | u8 flags | u16 reserved | u32 id | body[len - 8]
// len counts everything after itself (8 + body length).
#ifndef SIMHELPER_WIRE_H
#define SIMHELPER_WIRE_H

#define SIMHELPER_VERSION "1.0.0"
#define SIM_PROTO 1

// Framing
#define SIM_LEN_MIN 8
#define SIM_HEADER 12
#define SIM_MAX_IN_BODY 4096
#define SIM_MAX_OUT_BODY 12582912
#define SIM_VIDEO_HEADER 24
#define SIM_STILL_HEADER 16

// Parent to helper
#define SIM_T_CONFIG 0x01
#define SIM_T_KEYFRAME 0x02
#define SIM_T_ACK 0x03
#define SIM_T_STILL 0x04
#define SIM_T_STATUS 0x05
#define SIM_T_BYE 0x06
#define SIM_T_TOUCH 0x10
#define SIM_T_SWIPE 0x11
#define SIM_T_BUTTON 0x12
#define SIM_T_HIDKEY 0x13
#define SIM_T_TEXT 0x14
#define SIM_T_INPUT_CANCEL 0x15

// Helper to parent
#define SIM_T_HELLO 0x80
#define SIM_T_START_FAILED 0x81
#define SIM_T_OK 0x82
#define SIM_T_ERROR 0x83
#define SIM_T_VIDEO_CONFIG 0x84
#define SIM_T_H264 0x85
#define SIM_T_JPEG 0x86
#define SIM_T_STILL_OUT 0x87
#define SIM_T_STATUS_OUT 0x88
#define SIM_T_EVENT 0x89
#define SIM_T_ENDED 0x8A

// Exact body lengths
#define SIM_BODY_CONFIG 24
#define SIM_BODY_ACK 8
#define SIM_BODY_STILL 4
#define SIM_BODY_TOUCH 8
#define SIM_BODY_SWIPE 12
#define SIM_BODY_BUTTON 4
#define SIM_BODY_HIDKEY 4
#define SIM_TEXT_MAX_BYTES 4000
#define SIM_TEXT_MAX_CHARS 1000
#define SIM_ERROR_TEXT_MAX 240

// ERROR codes
#define SIM_E_BAD_LENGTH 1
#define SIM_E_BAD_FRAME 2
#define SIM_E_UNKNOWN_TYPE 3
#define SIM_E_BAD_VALUE 4
#define SIM_E_RATE_LIMITED 5
#define SIM_E_BUSY 6
#define SIM_E_NOT_SUPPORTED 7
#define SIM_E_DEVICE_NOT_READY 8
#define SIM_E_INPUT_FAILED 9
#define SIM_E_TEXT_UNMAPPABLE 10
#define SIM_E_TOO_LARGE 11
#define SIM_E_INTERNAL 12

// CONFIG ranges
#define SIM_LONG_SIDE_MIN 160
#define SIM_LONG_SIDE_MAX 4096
#define SIM_FPS_MAX 60
#define SIM_BITRATE_MIN 100000
#define SIM_BITRATE_MAX 20000000
#define SIM_WINDOW_MAX 8
#define SIM_ENCODER_MAX 3
#define SIM_REFINE_MAX 3
#define SIM_KEY_INTERVAL_MAX 600
#define SIM_JPEG_FPS_MAX 30
#define SIM_JPEG_QUALITY_MIN 10
#define SIM_JPEG_QUALITY_MAX 95
#define SIM_JPEG_WINDOW_MAX 4

// Encoders (CONFIG byte 9)
#define SIM_ENC_AUTO 0
#define SIM_ENC_HARDWARE 1
#define SIM_ENC_LOWLATENCY 2
#define SIM_ENC_SOFTWARE 3

// Streams (ACK byte 0)
#define SIM_STREAM_H264 1
#define SIM_STREAM_JPEG 2

// H264 and JPEG header flags
#define SIM_VF_KEY 1
#define SIM_VF_REFINE 2
#define SIM_VF_FORCED 4

// STILL
#define SIM_STILL_PNG 1
#define SIM_STILL_JPEG 2
#define SIM_STILL_QUALITY_MAX 100
#define SIM_STILL_FELL_BACK 1

// TOUCH
#define SIM_TOUCH_DOWN 1
#define SIM_TOUCH_MOVE 2
#define SIM_TOUCH_UP 3

// SWIPE
#define SIM_SWIPE_MS_MIN 50
#define SIM_SWIPE_MS_MAX 5000
#define SIM_SWIPE_STEPS_MIN 2
#define SIM_SWIPE_STEPS_MAX 120

// BUTTON
#define SIM_BUTTON_HOME 1
#define SIM_BUTTON_LOCK 2
#define SIM_BUTTON_SIDE 3
#define SIM_BUTTON_SIRI 4
// A foldable's pose and the device's turn: a press only, and only where the
// simulator's own services take them (hello lists them then)
#define SIM_BUTTON_POSE_CLOSED 5
#define SIM_BUTTON_POSE_BOOK 6
#define SIM_BUTTON_POSE_OPEN 7
#define SIM_BUTTON_TURN_PORTRAIT 8
#define SIM_BUTTON_TURN_RIGHT 9
#define SIM_BUTTON_TURN_LEFT 10
#define SIM_BUTTON_MAX 10
#define SIM_ACTION_PRESS 1
#define SIM_ACTION_DOWN 2
#define SIM_ACTION_UP 3
#define SIM_HOLD_MS_MIN 20
#define SIM_HOLD_MS_MAX 5000
#define SIM_HOLD_MS_DEFAULT 80

// HIDKEY
#define SIM_USAGE_MIN 4
#define SIM_USAGE_MAX 231
#define SIM_MOD_SHIFT 1
#define SIM_MOD_CONTROL 2
#define SIM_MOD_OPTION 4
#define SIM_MOD_COMMAND 8

// Limits the helper enforces
#define SIM_INPUT_PER_SECOND 240
#define SIM_INPUT_BURST 60
#define SIM_HID_QUEUE_MAX 256
// Queued input work (text, swipes, holds) is capped at this many ms.
#define SIM_INPUT_QUEUE_MS_MAX 20000
// CONFIG messages are applied at most this often; the newest wins.
#define SIM_CONFIG_MIN_MS 100
// A key event takes about this long to deliver (measured on Xcode 27.2):
// the first estimate of queued typing time, refined as keys are sent.
#define SIM_KEY_EVENT_MS 21
#define SIM_STILL_PER_SECOND 4
#define SIM_KEYFRAME_MIN_MS 500
#define SIM_DRAG_SPACING_MS 17
#define SIM_STUCK_TOUCH_MS 30000
#define SIM_OUT_GUARD_BYTES 4194304
#define SIM_OUT_STALL_BYTES 16777216
#define SIM_OUT_STALL_MS 30000

// Exit codes
#define SIM_EXIT_OK 0
#define SIM_EXIT_PROTOCOL 2
#define SIM_EXIT_UNSUPPORTED 3
#define SIM_EXIT_DEVICE 4
#define SIM_EXIT_BUSY 5
#define SIM_EXIT_INTERNAL 6
#define SIM_EXIT_BAD_ARGS 64

#endif
