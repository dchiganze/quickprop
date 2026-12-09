import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canReadSharedFlyerTemplate,
  isOwnUploadedFlyerTemplatePath,
  isOwnUploadedProfileAvatarUrl,
} from "./profile-avatar";

const avatarUrl = (userId: number, extension = "jpg") =>
  `https://www.quickprop.co.zw/api/storage/objects/uploads/${userId}/123e4567-e89b-12d3-a456-426614174000.${extension}`;

test("profile avatar URLs must be HTTPS images uploaded to the signed-in agent's storage path", () => {
  assert.equal(isOwnUploadedProfileAvatarUrl(avatarUrl(42), 42), true);
  assert.equal(isOwnUploadedProfileAvatarUrl(avatarUrl(42, "heic"), 42), true);
  assert.equal(isOwnUploadedProfileAvatarUrl(avatarUrl(43), 42), false);
  assert.equal(isOwnUploadedProfileAvatarUrl(avatarUrl(42).replace("https:", "http:"), 42), false);
  assert.equal(isOwnUploadedProfileAvatarUrl("https://images.example/profile.jpg", 42), false);
  assert.equal(isOwnUploadedProfileAvatarUrl(`${avatarUrl(42)}?tracking=1`, 42), false);
  assert.equal(isOwnUploadedProfileAvatarUrl(avatarUrl(42, "svg"), 42), false);
});

test("flyer templates must be image uploads owned by the signed-in agent", () => {
  const path = (userId: number, extension = "png") =>
    `/objects/uploads/${userId}/123e4567-e89b-12d3-a456-426614174000.${extension}`;
  assert.equal(isOwnUploadedFlyerTemplatePath(path(42), 42), true);
  assert.equal(isOwnUploadedFlyerTemplatePath(path(42, "jpg"), 42), true);
  assert.equal(isOwnUploadedFlyerTemplatePath(path(42, "webp"), 42), true);
  assert.equal(isOwnUploadedFlyerTemplatePath(path(43), 42), false);
  assert.equal(isOwnUploadedFlyerTemplatePath(path(42, "pdf"), 42), false);
  assert.equal(isOwnUploadedFlyerTemplatePath("https://example.com/template.png", 42), false);
});

test("shared flyer templates stay within an active agency and eligible staff roles", () => {
  const sharedTemplateAccess = {
    requesterId: 42,
    requesterRole: "agent",
    templateOwnerId: 43,
    templateOwnerRole: "senior_agent",
    templateOwnerBranchId: 8,
    activeAgencyBranchIds: [8, 9],
  };
  assert.equal(canReadSharedFlyerTemplate(sharedTemplateAccess), true);
  assert.equal(canReadSharedFlyerTemplate({ ...sharedTemplateAccess, templateOwnerBranchId: 10 }), false);
  assert.equal(canReadSharedFlyerTemplate({ ...sharedTemplateAccess, requesterRole: "buyer" }), false);
  assert.equal(canReadSharedFlyerTemplate({ ...sharedTemplateAccess, templateOwnerRole: "buyer" }), false);
  assert.equal(canReadSharedFlyerTemplate({ ...sharedTemplateAccess, templateOwnerBranchId: null }), false);
});
