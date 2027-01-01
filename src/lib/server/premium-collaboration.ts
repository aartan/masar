import { ApiError } from "@/lib/api";

/**
 * Proxy client for the premium API's collaboration endpoints. Mirrors the
 * image-storage client: the local API never holds credentials and forwards
 * requests with the session token Electron passes as environment variables.
 * Unavailable outside premium sync mirrors.
 */

export type CollaboratorRole = "owner" | "editor" | "viewer";
export type InviteRole = "editor" | "viewer";

export interface RemoteMember {
  userId: string;
  name: string;
  email: string;
  role: CollaboratorRole;
  joinedAt: string;
}

export interface RemoteAssignmentIdentity {
  userId: string;
  name: string | null;
  status: "active" | "former" | "deleted";
  imageUrl: string | null;
}

export interface RemoteAssignmentSnapshot {
  members: RemoteMember[];
  identities: RemoteAssignmentIdentity[];
}

export interface RemoteInvite {
  id: string;
  projectId: string;
  projectName: string;
  email: string;
  role: InviteRole;
  inviterName: string;
  expiresAt: string;
  createdAt: string;
}

export interface RemoteNotification {
  id: string;
  type: string;
  actorName: string | null;
  projectId: string | null;
  projectName: string | null;
  entityType: string | null;
  entityId: string | null;
  commentId: string | null;
  /**
   * Board containing the comment's target, resolved in the recipient's
   * workspace. `null` for non-comment notifications, deleted boards and
   * revoked members; absent on older servers.
   */
  boardName?: string | null;
  /**
   * Single-lined, truncated comment body. `null` for non-comment
   * notifications, deleted comments and revoked members; absent on older
   * servers.
   */
  commentPreview?: string | null;
  createdAt: string;
  /** Present on notification-state-capable servers; absent on older servers. */
  read?: boolean;
}

export interface RemoteNotificationFeed {
  notifications: RemoteNotification[];
  dismissedInviteIds?: string[];
}

export interface NotificationStateUpdate {
  readIds?: string[];
  dismissedIds?: string[];
  dismissedInviteIds?: string[];
}

export interface CollaborationClient {
  capabilities(): Promise<{ collaboration: boolean; notificationState?: boolean }>;
  listMembers(projectId: string): Promise<RemoteMember[]>;
  listAssignmentDirectory(projectId: string): Promise<RemoteAssignmentSnapshot>;
  invite(projectId: string, email: string, role: InviteRole): Promise<void>;
  cancelInvite(projectId: string, inviteId: string): Promise<void>;
  resendInvite(projectId: string, inviteId: string): Promise<void>;
  changeRole(projectId: string, userId: string, role: InviteRole): Promise<void>;
  removeMember(projectId: string, userId: string): Promise<void>;
  transfer(projectId: string, newOwnerUserId: string): Promise<void>;
  listInvites(): Promise<RemoteInvite[]>;
  listNotifications(): Promise<RemoteNotificationFeed>;
  applyNotificationState(update: NotificationStateUpdate): Promise<void>;
  acceptInvite(inviteId: string): Promise<void>;
  declineInvite(inviteId: string): Promise<void>;
}

export function collaborationConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MASAR_API_URL?.trim() && env.MASAR_SYNC_TOKEN?.trim());
}

export function collaborationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MASAR_SYNC_SCOPE?.trim()) && collaborationConfigured(env);
}

function normalizeApiUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

interface ErrorBody {
  error?: string;
  code?: string;
}

export function createCollaborationClient(config: {
  apiUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}): CollaborationClient {
  const apiUrl = normalizeApiUrl(config.apiUrl);
  const fetchImpl = config.fetchImpl ?? fetch;

  async function send(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${config.token}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message =
        error instanceof Error && error.name === "TimeoutError"
          ? "The collaboration service took too long to respond."
          : "Could not reach the collaboration service. Check your connection.";
      throw new ApiError(message, 502);
    }
    if (!response.ok) {
      let body: ErrorBody | null = null;
      try {
        body = (await response.json()) as ErrorBody;
      } catch {
        body = null;
      }
      throw new ApiError(
        body?.error ?? `The collaboration service returned ${response.status}.`,
        response.status,
        body?.code ? { code: body.code } : undefined,
      );
    }
    return response;
  }

  async function sendJson(path: string, init: RequestInit = {}): Promise<Response> {
    return send(path, init);
  }

  return {
    async capabilities() {
      const response = await sendJson("/v1/capabilities");
      return (await response.json()) as { collaboration: boolean; notificationState?: boolean };
    },
    async listMembers(projectId) {
      const response = await sendJson(`/v1/projects/${encodeURIComponent(projectId)}/members`);
      const payload = (await response.json()) as { members: RemoteMember[] };
      return payload.members;
    },
    async listAssignmentDirectory(projectId) {
      const response = await sendJson(
        `/v1/projects/${encodeURIComponent(projectId)}/assignment-directory`,
      );
      return (await response.json()) as RemoteAssignmentSnapshot;
    },
    async invite(projectId, email, role) {
      await sendJson(`/v1/projects/${encodeURIComponent(projectId)}/invites`, {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
    },
    async cancelInvite(projectId, inviteId) {
      await sendJson(
        `/v1/projects/${encodeURIComponent(projectId)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" },
      );
    },
    async resendInvite(projectId, inviteId) {
      await sendJson(
        `/v1/projects/${encodeURIComponent(projectId)}/invites/${encodeURIComponent(inviteId)}/resend`,
        { method: "POST" },
      );
    },
    async changeRole(projectId, userId, role) {
      await sendJson(
        `/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        { method: "PATCH", body: JSON.stringify({ role }) },
      );
    },
    async removeMember(projectId, userId) {
      await sendJson(
        `/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      );
    },
    async transfer(projectId, newOwnerUserId) {
      await sendJson(`/v1/projects/${encodeURIComponent(projectId)}/transfer`, {
        method: "POST",
        body: JSON.stringify({ newOwnerUserId }),
      });
    },
    async listInvites() {
      const response = await sendJson("/v1/invites");
      const payload = (await response.json()) as { invites: RemoteInvite[] };
      return payload.invites;
    },
    async listNotifications() {
      const response = await sendJson("/v1/notifications?limit=100");
      const payload = (await response.json()) as RemoteNotificationFeed;
      return {
        notifications: payload.notifications,
        dismissedInviteIds: payload.dismissedInviteIds ?? [],
      };
    },
    async applyNotificationState(update) {
      await sendJson("/v1/notifications/state", {
        method: "POST",
        body: JSON.stringify(update),
      });
    },
    async acceptInvite(inviteId) {
      try {
        await sendJson(`/v1/invites/${encodeURIComponent(inviteId)}/accept`, {
          method: "POST",
        });
      } catch (error) {
        // A committed acceptance whose response was lost must not read as a
        // failure: the server answers idempotently with 200, and older
        // servers reply 410 invite_consumed — both mean the membership exists.
        if (
          error instanceof ApiError &&
          error.status === 410 &&
          error.extra?.code === "invite_consumed"
        ) {
          return;
        }
        throw error;
      }
    },
    async declineInvite(inviteId) {
      await sendJson(`/v1/invites/${encodeURIComponent(inviteId)}/decline`, {
        method: "POST",
      });
    },
  };
}

export function collaborationClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): CollaborationClient | null {
  const apiUrl = env.MASAR_API_URL?.trim();
  const token = env.MASAR_SYNC_TOKEN?.trim();
  if (!apiUrl || !token) return null;
  return createCollaborationClient({ apiUrl, token });
}
