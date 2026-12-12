import test from "node:test";
import assert from "node:assert/strict";
import { normalizePermissions } from "../modules/settings/permissionUtils.js";

test("normalizePermissions keeps dotted action keys", () => {
  const views = normalizePermissions({
    "dashboard.view": true,
    "settings.users.edit": false,
  });

  assert.equal(views["dashboard.view"], true);
  assert.equal(views["settings.users.edit"], false);
  assert.equal(views["dashboard.add"], false);
});