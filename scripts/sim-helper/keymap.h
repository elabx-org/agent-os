// US keyboard layout: character -> HID keyboard usage, and whether Shift is held.
// Mirrored by lib/sim/keymap.ts; tests/unit/sim-wire-sync.test.ts checks every row.
// SIM_KEY(code point, usage, shift)
#ifndef SIMHELPER_KEYMAP_H
#define SIMHELPER_KEYMAP_H

#define SIM_KEYMAP_ROWS \
  SIM_KEY(9, 43, 0) /* tab */ \
  SIM_KEY(10, 40, 0) /* newline */ \
  SIM_KEY(32, 44, 0) /* space */ \
  SIM_KEY(33, 30, 1) /* ! */ \
  SIM_KEY(34, 52, 1) /* " */ \
  SIM_KEY(35, 32, 1) /* # */ \
  SIM_KEY(36, 33, 1) /* $ */ \
  SIM_KEY(37, 34, 1) /* % */ \
  SIM_KEY(38, 36, 1) /* & */ \
  SIM_KEY(39, 52, 0) /* ' */ \
  SIM_KEY(40, 38, 1) /* ( */ \
  SIM_KEY(41, 39, 1) /* ) */ \
  SIM_KEY(42, 37, 1) /* * */ \
  SIM_KEY(43, 46, 1) /* + */ \
  SIM_KEY(44, 54, 0) /* , */ \
  SIM_KEY(45, 45, 0) /* - */ \
  SIM_KEY(46, 55, 0) /* . */ \
  SIM_KEY(47, 56, 0) /* / */ \
  SIM_KEY(48, 39, 0) /* 0 */ \
  SIM_KEY(49, 30, 0) /* 1 */ \
  SIM_KEY(50, 31, 0) /* 2 */ \
  SIM_KEY(51, 32, 0) /* 3 */ \
  SIM_KEY(52, 33, 0) /* 4 */ \
  SIM_KEY(53, 34, 0) /* 5 */ \
  SIM_KEY(54, 35, 0) /* 6 */ \
  SIM_KEY(55, 36, 0) /* 7 */ \
  SIM_KEY(56, 37, 0) /* 8 */ \
  SIM_KEY(57, 38, 0) /* 9 */ \
  SIM_KEY(58, 51, 1) /* : */ \
  SIM_KEY(59, 51, 0) /* ; */ \
  SIM_KEY(60, 54, 1) /* < */ \
  SIM_KEY(61, 46, 0) /* = */ \
  SIM_KEY(62, 55, 1) /* > */ \
  SIM_KEY(63, 56, 1) /* ? */ \
  SIM_KEY(64, 31, 1) /* @ */ \
  SIM_KEY(65, 4, 1) /* A */ \
  SIM_KEY(66, 5, 1) /* B */ \
  SIM_KEY(67, 6, 1) /* C */ \
  SIM_KEY(68, 7, 1) /* D */ \
  SIM_KEY(69, 8, 1) /* E */ \
  SIM_KEY(70, 9, 1) /* F */ \
  SIM_KEY(71, 10, 1) /* G */ \
  SIM_KEY(72, 11, 1) /* H */ \
  SIM_KEY(73, 12, 1) /* I */ \
  SIM_KEY(74, 13, 1) /* J */ \
  SIM_KEY(75, 14, 1) /* K */ \
  SIM_KEY(76, 15, 1) /* L */ \
  SIM_KEY(77, 16, 1) /* M */ \
  SIM_KEY(78, 17, 1) /* N */ \
  SIM_KEY(79, 18, 1) /* O */ \
  SIM_KEY(80, 19, 1) /* P */ \
  SIM_KEY(81, 20, 1) /* Q */ \
  SIM_KEY(82, 21, 1) /* R */ \
  SIM_KEY(83, 22, 1) /* S */ \
  SIM_KEY(84, 23, 1) /* T */ \
  SIM_KEY(85, 24, 1) /* U */ \
  SIM_KEY(86, 25, 1) /* V */ \
  SIM_KEY(87, 26, 1) /* W */ \
  SIM_KEY(88, 27, 1) /* X */ \
  SIM_KEY(89, 28, 1) /* Y */ \
  SIM_KEY(90, 29, 1) /* Z */ \
  SIM_KEY(91, 47, 0) /* [ */ \
  SIM_KEY(92, 49, 0) /* backslash */ \
  SIM_KEY(93, 48, 0) /* ] */ \
  SIM_KEY(94, 35, 1) /* ^ */ \
  SIM_KEY(95, 45, 1) /* _ */ \
  SIM_KEY(96, 53, 0) /* ` */ \
  SIM_KEY(97, 4, 0) /* a */ \
  SIM_KEY(98, 5, 0) /* b */ \
  SIM_KEY(99, 6, 0) /* c */ \
  SIM_KEY(100, 7, 0) /* d */ \
  SIM_KEY(101, 8, 0) /* e */ \
  SIM_KEY(102, 9, 0) /* f */ \
  SIM_KEY(103, 10, 0) /* g */ \
  SIM_KEY(104, 11, 0) /* h */ \
  SIM_KEY(105, 12, 0) /* i */ \
  SIM_KEY(106, 13, 0) /* j */ \
  SIM_KEY(107, 14, 0) /* k */ \
  SIM_KEY(108, 15, 0) /* l */ \
  SIM_KEY(109, 16, 0) /* m */ \
  SIM_KEY(110, 17, 0) /* n */ \
  SIM_KEY(111, 18, 0) /* o */ \
  SIM_KEY(112, 19, 0) /* p */ \
  SIM_KEY(113, 20, 0) /* q */ \
  SIM_KEY(114, 21, 0) /* r */ \
  SIM_KEY(115, 22, 0) /* s */ \
  SIM_KEY(116, 23, 0) /* t */ \
  SIM_KEY(117, 24, 0) /* u */ \
  SIM_KEY(118, 25, 0) /* v */ \
  SIM_KEY(119, 26, 0) /* w */ \
  SIM_KEY(120, 27, 0) /* x */ \
  SIM_KEY(121, 28, 0) /* y */ \
  SIM_KEY(122, 29, 0) /* z */ \
  SIM_KEY(123, 47, 1) /* { */ \
  SIM_KEY(124, 49, 1) /* | */ \
  SIM_KEY(125, 48, 1) /* } */ \
  SIM_KEY(126, 53, 1) /* ~ */

#define SIM_KEYMAP_COUNT 97

#endif
