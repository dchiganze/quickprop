const PROFILE_AVATAR_PATH = /^\/api\/storage\/objects\/uploads\/(\d+)\/[a-f0-9-]{36}\.(?:jpe?g|png|webp|heic|gif)$/i;
const AGENT_FLYER_TEMPLATE_PATH = /^\/objects\/uploads\/(\d+)\/[a-f0-9-]{36}\.(?:jpe?g|png|webp)$/i;

export function isOwnUploadedProfileAvatarUrl(value: string, userId: number): boolean {
  if (!Number.isSafeInteger(userId) || userId < 1) return false;

  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return false;
    }

    const match = url.pathname.match(PROFILE_AVATAR_PATH);
    return Boolean(match && Number(match[1]) === userId);
  } catch {
    return false;
  }
}

export function isOwnUploadedFlyerTemplatePath(value: string, userId: number): boolean {
  if (!Number.isSafeInteger(userId) || userId < 1) return false;
  const match = value.match(AGENT_FLYER_TEMPLATE_PATH);
  return Boolean(match && Number(match[1]) === userId);
}

export function canReadSharedFlyerTemplate(input: {
  requesterId: number;
  requesterRole: string;
  templateOwnerId: number;
  templateOwnerRole: string;
  templateOwnerBranchId: number | null;
  activeAgencyBranchIds: number[] | undefined;
}): boolean {
  return input.requesterId !== input.templateOwnerId
    && ["agent", "senior_agent", "principal", "admin", "administrator", "quickprop_admin"].includes(input.requesterRole)
    && ["agent", "senior_agent", "principal"].includes(input.templateOwnerRole)
    && input.templateOwnerBranchId != null
    && input.activeAgencyBranchIds?.includes(input.templateOwnerBranchId) === true;
}
