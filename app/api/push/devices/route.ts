import { NextRequest, NextResponse } from "next/server";
import { readPushConfig, writePushConfig } from "@/lib/push/config";
import { requireUserPage } from "@/lib/user-proof";

// POST /api/push/devices - { token }: the iOS app's APNs device token. The
// app's page sends it (ios/App/AppModel.swift registerPushToken) as a
// plain fetch that can't re-prove, so the per-boot proof cookie isn't
// asked for (a restart or a sign-in redirect would lose the phone). An
// agent's marker, another site, or no sign-in (when it is set up) is
// refused: a session can't add a phone of its own to the ones notified
export async function POST(request: NextRequest) {
  const proof = requireUserPage(request);
  if (!proof.ok) {
    return NextResponse.json(
      { error: "user_only", reason: proof.reason },
      { status: 403 }
    );
  }
  const { token } = (await request.json().catch(() => ({}))) as {
    token?: unknown;
  };
  if (typeof token !== "string" || !/^[0-9a-f]{32,200}$/i.test(token)) {
    return NextResponse.json({ error: "token required" }, { status: 400 });
  }
  const config = readPushConfig();
  if (!config.devices.some((d) => d.token === token)) {
    config.devices.push({ token, addedAt: new Date().toISOString() });
    writePushConfig(config);
  }
  return NextResponse.json({ ok: true, devices: config.devices.length });
}
