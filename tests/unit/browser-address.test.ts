/**
 * The chat browser's address classes (lib/browser/address.ts): IPv4 and
 * IPv6 ranges, IPv4 inside IPv6, names before DNS.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyHost,
  classifyIp,
  parseIPv4,
  parseIPv6,
} from "../../lib/browser/address";

test("IPv4: loopback, private, CGNAT, link-local, metadata, reserved, public", () => {
  const cases: [string, string][] = [
    ["127.0.0.1", "loopback"],
    ["127.255.1.2", "loopback"],
    ["10.0.0.1", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["172.32.0.1", "public"],
    ["172.15.0.1", "public"],
    ["192.168.1.20", "private"],
    ["100.64.0.1", "private"],
    ["100.127.255.255", "private"],
    ["100.128.0.1", "public"],
    ["169.254.1.1", "linklocal"],
    ["169.254.169.254", "metadata"],
    ["169.254.170.2", "metadata"],
    ["100.100.100.200", "metadata"],
    ["192.0.0.192", "metadata"],
    ["0.0.0.0", "reserved"],
    ["0.1.2.3", "reserved"],
    ["192.0.2.1", "reserved"],
    ["198.18.0.1", "reserved"],
    ["198.51.100.7", "reserved"],
    ["203.0.113.9", "reserved"],
    ["224.0.0.1", "reserved"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
    ["8.8.8.8", "public"],
    ["93.184.215.14", "public"],
  ];
  for (const [ip, kind] of cases) assert.equal(classifyIp(ip), kind, ip);
});

test("IPv4 parsing is strict: no leading zeros, four parts, 0..255", () => {
  assert.deepEqual(parseIPv4("1.2.3.4"), [1, 2, 3, 4]);
  for (const bad of [
    "01.2.3.4",
    "1.2.3",
    "1.2.3.4.5",
    "256.1.1.1",
    "a.b.c.d",
    "1.2.3.-4",
  ])
    assert.equal(parseIPv4(bad), null, bad);
});

test("IPv6: groups, :: shortening, IPv4 tails, brackets, no zones", () => {
  assert.deepEqual(parseIPv6("::1"), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(parseIPv6("[::1]"), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(
    parseIPv6("::ffff:127.0.0.1"),
    [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]
  );
  assert.deepEqual(parseIPv6("2001:db8::"), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 0]);
  assert.equal(parseIPv6("fe80::1%eth0"), null);
  assert.equal(parseIPv6("1::2::3"), null);
  assert.equal(parseIPv6("1:2:3:4:5:6:7"), null);
  assert.equal(parseIPv6("12345::"), null);
  assert.equal(parseIPv6("::ffff:999.0.0.1"), null);
});

test("IPv6 classes, IPv4 inside IPv6 judged by the IPv4 address", () => {
  const cases: [string, string][] = [
    ["::1", "loopback"],
    ["::", "reserved"],
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:7f00:1", "loopback"],
    ["::ffff:10.0.0.1", "private"],
    ["::ffff:169.254.169.254", "metadata"],
    ["::ffff:8.8.8.8", "public"],
    ["::127.0.0.1", "reserved"],
    ["64:ff9b::7f00:1", "loopback"],
    ["64:ff9b::a9fe:a9fe", "metadata"],
    ["64:ff9b::808:808", "public"],
    ["64:ff9b:1::1", "private"],
    ["2002:7f00:1::", "loopback"],
    ["2002:c0a8:101::1", "private"],
    ["2001:0:1::1", "reserved"],
    ["2001:db8::1", "reserved"],
    ["100::1", "reserved"],
    ["fd00:ec2::254", "metadata"],
    ["fc00::1", "private"],
    ["fd12:3456::1", "private"],
    ["fe80::1", "linklocal"],
    ["febf::1", "linklocal"],
    ["fec0::1", "private"],
    ["ff02::1", "reserved"],
    ["2606:4700:4700::1111", "public"],
  ];
  for (const [ip, kind] of cases) assert.equal(classifyIp(ip), kind, ip);
});

test("names before DNS: localhost, metadata names, intranet shapes, public", () => {
  const cases: [string, string][] = [
    ["localhost", "loopback"],
    ["LOCALHOST", "loopback"],
    ["app.localhost", "loopback"],
    ["localhost.", "loopback"],
    ["metadata.google.internal", "metadata"],
    ["metadata", "metadata"],
    ["instance-data", "metadata"],
    ["nas", "private"],
    ["printer.local", "private"],
    ["box.lan", "private"],
    ["svc.internal", "private"],
    ["router.home.arpa", "private"],
    ["github.com", "public"],
    ["xn--bcher-kva.example", "public"],
    ["[::1]", "loopback"],
    ["127.0.0.1", "loopback"],
  ];
  for (const [h, kind] of cases) assert.equal(classifyHost(h), kind, h);
});
