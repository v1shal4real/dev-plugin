/** Who the user is in Task Mapper. Only a leader can create a work board. */
export const ROLES = ['developer', 'leader'] as const;

export type Role = (typeof ROLES)[number];

export const DEFAULT_ROLE: Role = 'developer';

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}
