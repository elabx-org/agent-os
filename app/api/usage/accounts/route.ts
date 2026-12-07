import { accountsOn } from "@/lib/ai-accounts/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { accountLimits } from "@/lib/usage/accounts";
import { usageFailed, usageGuard, usageJson } from "@/lib/usage/guard";
import type { UsageAccountsAnswer } from "@/lib/usage/types";

export const dynamic = "force-dynamic";

// GET /api/usage/accounts - each AI account of this server with its 5-hour
// and weekly figures and reset times (UsageAccountsAnswer): labels and
// numbers only. The owner's page alone (a chat is refused); on a linked
// machine the hub's usage page reaches it down the link. Labs' Usage and
// Labs' AI accounts both on, else 404
export async function GET(request: Request) {
  const refuse = usageGuard(request, "read");
  if (refuse) return refuse;
  if (!accountsOn()) return usageJson({ error: "not_found" }, 404);
  if (isAgentOrigin(request))
    return usageJson(
      {
        error: "Only you can see this, on your AgentOS page",
        code: "owner_only",
      },
      403
    );
  try {
    const answer: UsageAccountsAnswer = { accounts: await accountLimits() };
    return usageJson(answer);
  } catch (error) {
    return usageFailed(error);
  }
}
