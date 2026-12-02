import { test } from "node:test";
import assert from "node:assert/strict";
import type { LinkState } from "../../lib/link/client";
import { HUB_UNRECOGNISED } from "../../lib/link/hub-pin";
import { describeLink, waitStep } from "../../lib/link/link-status";

// --- What `agent-os link wait` makes of the state file ---

test("link wait: a refusal from before the restart isn't the answer", () => {
  const since = 1_000_000;
  const file = (state: LinkState, at: number) => ({
    hubUrl: "https://hub.example",
    name: "Mac",
    state,
    updateTo: null,
    at,
  });
  const refused: LinkState = { status: "refused", reason: HUB_UNRECOGNISED };
  // The old service's word, about the old settings: keep waiting
  assert.deepEqual(waitStep(file(refused, since - 5), since), {
    line: "Not connected yet",
    done: null,
  });
  assert.equal(
    waitStep(file({ status: "signin", httpStatus: 401 }, since - 1), since)
      .done,
    null
  );
  // The new service's own refusal is the answer
  assert.deepEqual(waitStep(file(refused, since + 5), since), {
    line: "This machine no longer recognises the hub. Link it again.",
    done: "failed",
  });
  assert.equal(
    waitStep(
      file({ status: "linked", machineId: "m", hubSha: null }, since + 5),
      since
    ).done,
    "linked"
  );
  assert.equal(waitStep(null, since).done, null);
  assert.equal(
    describeLink(file({ status: "refused", reason: "removed" }, since)),
    "This machine was removed in AgentOS. Add it again from Settings, Machines."
  );
});
