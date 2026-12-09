/**
 * The console's only way to reach the platform API (/api/v1, same origin).
 *
 * Why it exists: every screen calls the API the same way: with the HttpOnly session cookie, the console header that
 *   proves the request came from the console (CSRF guard), and one error shape (RFC 9457 problem details).
 * Purpose: `api.get/post/patch/put/delete`, the `Problem` error with field messages, and typed shapes the screens share.
 * Must never: store or read a session token in JavaScript, call another origin, or hide an error from the user.
 * Dependencies: browser fetch. Consumers: every console screen.
 */
export interface FieldError { field: string; message: string }

export class Problem extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fieldErrors: FieldError[] = []) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'X-GetItAll-Client': 'console', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new Problem(0, 'network', 'The server could not be reached. Check your connection and try again.');
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!response.ok) {
    const detail = data?.detail ?? `The server answered ${response.status}.`;
    const problem = new Problem(response.status, data?.code ?? 'error', detail, data?.errors ?? data?.fieldErrors ?? []);
    if (response.status === 401 && !path.startsWith('/auth/otp')) window.dispatchEvent(new CustomEvent('getitall:logged-out'));
    if (problem.code === 'mfa_required' || problem.code === 'password_change_required') window.dispatchEvent(new CustomEvent('getitall:mfa-required'));
    throw problem;
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => call<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => call<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => call<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => call<T>('PUT', path, body),
  delete: <T>(path: string) => call<T>('DELETE', path),
};

export const query = (params: Record<string, string | number | null | undefined>) => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

export interface Assignment { roleCode: string; level: string; scopeNodeId: string | null; organisationId: string | null; permissions: string[] }
export interface Me {
  person: { id: string; name: string };
  staff: boolean;
  mfa: { required: boolean; enrolled: boolean; verified: boolean; requiredByPolicy: boolean };
  loginId: string | null;
  passwordChangeRequired: boolean;
  assignments: Assignment[];
}
export interface Place {
  id: string; level: string; parentId: string | null; path: string[]; code: string; name: string; status: string;
  gstStateCode: string | null; pincodes: string[] | null; polygon: unknown; centreType: string | null; timezone: string | null; version: number;
}
export interface Person { id: string; name: string; phone: string; email: string | null; status: string; version: number; createdAt: string; loginId: string | null }
export interface PersonAssignment {
  id: string; roleCode: string; roleName: string; level: string; departmentName: string; scopeNodeId: string | null;
  scopeName: string | null; scopeLevel: string | null; validFrom: string; validTo: string | null; status: string;
}
export interface Department { id: string; code: string; name: string; status: string; version: number }
export interface Role { id: string; code: string; name: string; level: string; status: string; version: number; departmentCode: string; departmentName: string; permissions: string[] }
export interface PermissionDefinition { key: string; description: string; readOnly: boolean; scoped: boolean }
export interface Approval {
  id: string; kind: string; summary: string; payload: Record<string, unknown>; scopeNodeId: string | null; requiredPermission: string;
  makerId: string; makerName: string; status: string; checkerId: string | null; checkerName: string | null; decidedAt: string | null;
  reason: string | null; createdAt: string; canDecide?: boolean; canDecideAlone?: boolean;
}
export interface Setting {
  key: string; label: string; description: string; group: string; ownerDepartment: string; scopes: string[]; risky: boolean;
  type: 'boolean' | 'integer' | 'enum' | 'string'; default: unknown; min?: number; max?: number; unit?: string; options?: string[];
  maxLength?: number; pattern?: string; value: unknown; source: string; sourceNodeId: string | null;
  scheduled: Array<{ kind: string; value: unknown; scopeNodeId: string | null; validFrom: string }>;
}
export interface AuditEntry {
  id: string; at: string; actorId: string | null; actorLabel: string; action: string; subjectType: string; subjectId: string;
  scopeNodeId: string | null; requestId: string | null; detail: Record<string, unknown>;
}

/** Whether any of my assignments holds this permission (the API still decides per record and scope). */
export const holds = (me: Me | null, permission: string) => !!me?.assignments.some((a) => a.permissions.includes(permission));
