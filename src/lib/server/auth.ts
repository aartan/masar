import { getLocalUser } from "./desktop";

export type LocalUser = Awaited<ReturnType<typeof getLocalUser>>;

export async function requireApiUser(): Promise<LocalUser> {
  return getLocalUser();
}
