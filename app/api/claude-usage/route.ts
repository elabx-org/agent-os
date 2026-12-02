import { NextResponse } from "next/server";
import { getClaudeUsage } from "@/lib/claude-usage";

// The fetch, cache and 429 backoff live in lib/claude-usage.ts, shared with
// the Limited detector
export async function GET() {
  const result = await getClaudeUsage();
  if ("data" in result) return NextResponse.json(result.data);
  // signIn: "waiting" lets the UI say Claude Code has to renew its sign-in
  return NextResponse.json(
    { error: result.error, signIn: result.signIn },
    { status: result.status }
  );
}
