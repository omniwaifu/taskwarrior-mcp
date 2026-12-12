import type {
  ListTasksRequest,
  TaskWarriorTask,
} from "../../types/task.js";
import { executeTaskWarriorCommandJson } from "../../utils/taskwarrior.js";
import { matchesProject } from "../../utils/actionability.js";
import { tagFilterArgs } from "../../utils/tags.js";

/**
 * List tasks based on various filter criteria
 */
export async function handleListTasks(
  args: ListTasksRequest,
): Promise<TaskWarriorTask[]> {
  const filters: string[] = [];

  if (args.project) {
    filters.push(`project:${args.project}`);
  }
  if (args.tags && args.tags.length > 0) {
    filters.push(...tagFilterArgs(args.tags));
  }
  if (args.status) {
    filters.push(`status:${args.status}`);
  }
  if (args.descriptionContains) {
    filters.push(`description.contains:${args.descriptionContains}`);
  }
  if (args.dueBefore) {
    filters.push(`due.before:${args.dueBefore}`);
  }
  if (args.dueAfter) {
    filters.push(`due.after:${args.dueAfter}`);
  }
  if (args.scheduledBefore) {
    filters.push(`scheduled.before:${args.scheduledBefore}`);
  }
  if (args.scheduledAfter) {
    filters.push(`scheduled.after:${args.scheduledAfter}`);
  }
  if (args.modifiedBefore) {
    filters.push(`modified.before:${args.modifiedBefore}`);
  }
  if (args.modifiedAfter) {
    filters.push(`modified.after:${args.modifiedAfter}`);
  }

  // Taskwarrior's project and tags.has filters also match prefixes and
  // substrings. Apply exact membership before counting or limiting matches.
  const tasks = await executeTaskWarriorCommandJson(filters);
  const matches = tasks.filter(task =>
    (!args.project || matchesProject(task, args.project)) &&
    (!args.tags || args.tags.every(tag => task.tags?.includes(tag))));
  return args.limit === undefined ? matches : matches.slice(0, args.limit);
}
