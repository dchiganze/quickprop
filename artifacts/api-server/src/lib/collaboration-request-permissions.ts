export type CollaborationRequestUpdateRole = "owner" | "requester";

export function collaborationRequestUpdateRole(input: {
  userId: number;
  requesterId: number;
  propertyOwnerId: number;
  nextStatus: "approved" | "declined" | "cancelled";
}): CollaborationRequestUpdateRole | null {
  if (input.propertyOwnerId === input.userId) return "owner";
  if (input.requesterId === input.userId && input.nextStatus === "cancelled") return "requester";
  return null;
}
