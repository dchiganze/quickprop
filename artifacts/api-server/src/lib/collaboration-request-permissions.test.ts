import assert from "node:assert/strict";
import test from "node:test";
import { collaborationRequestUpdateRole } from "./collaboration-request-permissions";

const request = {
  requesterId: 12,
  propertyOwnerId: 34,
};

test("allows the requester to cancel their request", () => {
  assert.equal(collaborationRequestUpdateRole({
    ...request,
    userId: request.requesterId,
    nextStatus: "cancelled",
  }), "requester");
});

test("does not allow the requester to approve or decline a request", () => {
  for (const nextStatus of ["approved", "declined"] as const) {
    assert.equal(collaborationRequestUpdateRole({
      ...request,
      userId: request.requesterId,
      nextStatus,
    }), null);
  }
});

test("allows the property owner to respond to a request", () => {
  for (const nextStatus of ["approved", "declined", "cancelled"] as const) {
    assert.equal(collaborationRequestUpdateRole({
      ...request,
      userId: request.propertyOwnerId,
      nextStatus,
    }), "owner");
  }
});

test("does not allow unrelated agents to update a request", () => {
  assert.equal(collaborationRequestUpdateRole({
    ...request,
    userId: 56,
    nextStatus: "cancelled",
  }), null);
});
