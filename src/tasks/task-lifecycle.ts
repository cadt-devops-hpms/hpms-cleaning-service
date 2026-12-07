import { TaskStatus } from '@prisma/client';

/** Guide §7.2. Anything else returns 409. `complete` is allowed straight from PENDING. */
export const ALLOWED_FROM = {
  start: [TaskStatus.PENDING],
  complete: [TaskStatus.PENDING, TaskStatus.IN_PROGRESS],
  cancel: [TaskStatus.PENDING, TaskStatus.IN_PROGRESS],
  assign: [TaskStatus.PENDING, TaskStatus.IN_PROGRESS],
} as const satisfies Record<string, readonly TaskStatus[]>;

export type TaskAction = keyof typeof ALLOWED_FROM;

export function canPerform(action: TaskAction, status: TaskStatus): boolean {
  return (ALLOWED_FROM[action] as readonly TaskStatus[]).includes(status);
}
