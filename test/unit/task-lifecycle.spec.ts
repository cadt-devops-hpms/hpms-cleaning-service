import { TaskStatus } from '@prisma/client';
import { canPerform, type TaskAction } from '../../src/tasks/task-lifecycle';

const ALL = Object.values(TaskStatus);
const allowed: Record<TaskAction, TaskStatus[]> = {
  start: ['PENDING'],
  complete: ['PENDING', 'IN_PROGRESS'],
  cancel: ['PENDING', 'IN_PROGRESS'],
  assign: ['PENDING', 'IN_PROGRESS'],
};

describe('task lifecycle', () => {
  const cases = (Object.keys(allowed) as TaskAction[]).flatMap((action) =>
    ALL.map((status) => [action, status, allowed[action].includes(status)] as const),
  );

  it.each(cases)('%s from %s allowed: %s', (action, status, ok) => {
    expect(canPerform(action, status)).toBe(ok);
  });

  it('nothing can happen to a finished task', () => {
    for (const action of Object.keys(allowed) as TaskAction[]) {
      expect(canPerform(action, 'COMPLETED')).toBe(false);
      expect(canPerform(action, 'CANCELLED')).toBe(false);
    }
  });
});
