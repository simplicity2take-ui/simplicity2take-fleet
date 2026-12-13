export interface InternalAdminProfile {
  role?: unknown;
  status?: unknown;
}

export function isActiveInternalAdmin(profile: InternalAdminProfile | null | undefined): boolean {
  return profile?.role === "admin" && profile.status === "Ativo";
}
