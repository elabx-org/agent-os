import { NextRequest, NextResponse } from "next/server";
import { getClaudeUsage } from "@/lib/claude-usage";
import {
  accountStore,
  accountsOn,
  usageAccountFor,
} from "@/lib/ai-accounts/server";

// The fetch, cache and 429 backoff live in lib/claude-usage.ts, shared with
// the Limited detector. ?account=<id> (Labs' AI accounts): that account's
// figures, read from its own sign-in the same way, with its own cache;
// without it, or with the flag off, the default's as always
export async function GET(request: NextRequest) {
  const asked = request.nextUrl.searchParams.get("account");
  let account = null;
  if (asked && accountsOn() && asked !== "default") {
    if (!accountStore().get(asked)) {
      return NextResponse.json({ error: "Unknown account" }, { status: 404 });
    }
    account = usageAccountFor(asked);
  }
  const result = await getClaudeUsage(account);
  if ("data" in result) return NextResponse.json(result.data);
  // signIn: "waiting" lets the UI say Claude Code has to renew its sign-in
  return NextResponse.json(
    { error: result.error, signIn: result.signIn },
    { status: result.status }
  );
}
