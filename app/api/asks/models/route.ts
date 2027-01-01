import { compareChoices, compareTally } from "@/lib/asks/compare";
import { askGuard, askJson, failed } from "@/lib/asks/guard";
import { askStore } from "@/lib/asks/store";
import { COMPARE_MAX, COMPARE_MIN } from "@/lib/asks/types";

export const dynamic = "force-dynamic";

// GET /api/asks/models - what a comparison can use here ({ choices: [{ id,
// name }], min, max }) and the tally of the owner's picks ({ tally: [{ id,
// compared, picked }] }, comparisons with a pick only). Labs' Compare
// models; the owner's page only, on the hub only
export async function GET(request: Request) {
  const refuse = askGuard(request, "read", ["compare"]);
  if (refuse) return refuse;
  try {
    const choices = compareChoices();
    return askJson({
      choices: choices.map((c) => ({ id: c.id, name: c.name })),
      min: COMPARE_MIN,
      max: COMPARE_MAX,
      tally: compareTally(askStore().picked(), choices),
    });
  } catch (error) {
    return failed(error);
  }
}
