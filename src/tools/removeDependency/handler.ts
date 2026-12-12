import type { RemoveDependencyRequest, TaskWarriorTask } from "../../types/task.js";
import {
  getTaskByUuid,
  setTaskDependencies,
} from "../../utils/taskwarrior.js";

/**
 * Remove a dependency between two tasks
 */
export async function handleRemoveDependency(
  args: RemoveDependencyRequest,
): Promise<TaskWarriorTask> {

  // Get current task to check dependencies
  const task = await getTaskByUuid(args.task_uuid);

  const dependency = args.depends_on_uuid.toLowerCase();
  const current = (task.depends ?? []).map(id => id.toLowerCase());
  if (!current.includes(dependency)) {
    throw new Error(`Task ${args.task_uuid} does not depend on ${args.depends_on_uuid}`);
  }

  // Remove the specific dependency
  // We need to set depends to all current dependencies except the one being removed
  const newDepends = current.filter(uuid => uuid !== dependency);

  await setTaskDependencies(task.uuid, newDepends);

  return await getTaskByUuid(args.task_uuid);

}
