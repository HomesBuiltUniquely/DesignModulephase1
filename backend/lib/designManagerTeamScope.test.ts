/**
 * Run: npx ts-node --transpile-only lib/designManagerTeamScope.test.ts
 */
import assert from "node:assert/strict";
import {
  assigneeVisibleToDesignManager,
  designManagerTeamAssigneeInClause,
} from "./designManagerTeamScope";

const DM_ID = 42;
const DESIGNER_ID = 100;

assert.ok(
  designManagerTeamAssigneeInClause("l.assigned_designer_id").includes("design_manager_id = ?"),
  "SQL fragment includes team designer clause",
);
assert.ok(
  designManagerTeamAssigneeInClause("l.assigned_designer_id").includes("id = ?"),
  "SQL fragment includes DM self id",
);

assert.equal(
  assigneeVisibleToDesignManager(DM_ID, DM_ID, null),
  true,
  "assignee is DM user",
);

assert.equal(
  assigneeVisibleToDesignManager(DESIGNER_ID, DM_ID, {
    role: "designer",
    design_manager_id: DM_ID,
  }),
  true,
  "designer under DM",
);

assert.equal(
  assigneeVisibleToDesignManager(DESIGNER_ID, DM_ID, {
    role: "designer",
    design_manager_id: 99,
  }),
  false,
  "designer under another DM",
);

assert.equal(
  assigneeVisibleToDesignManager(DESIGNER_ID, DM_ID, {
    role: "design_manager",
    design_manager_id: null,
  }),
  false,
  "another design manager assignee",
);

assert.equal(assigneeVisibleToDesignManager(null, DM_ID, null), false, "null assignee");
assert.equal(assigneeVisibleToDesignManager(undefined, DM_ID, null), false, "undefined assignee");

console.log("designManagerTeamScope.test.ts: all assertions passed");