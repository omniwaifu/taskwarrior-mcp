import { GTD_CONFIGURATION } from "../../utils/attributes.js";
import { hasModifications } from "../../types/task.js";
import { parseTaskwarriorDate } from "../../utils/dates.js";
import type {
  ModifyTaskRequest,
  TaskWarriorTask,
} from "../../types/task.js";
import {
  executeTaskWarriorCommandRaw,
  getTaskByUuid,
  READ_OPTIONS,
} from "../../utils/taskwarrior.js";
import { mergeTags, tagAssignmentArg } from "../../utils/tags.js";

import { OperationError, operationResult } from "../../utils/operationResult.js";

async function validateStatus(changes: ModifyTaskRequest, task: TaskWarriorTask) {
  const { status, wait, recur, due } = changes;
  const open = task.status === "pending" || task.status === "waiting";
  if (status === "waiting") {
    if (!open || recur || !wait?.trim() ||
        await executeTaskWarriorCommandRaw([...READ_OPTIONS, "rc.verbose=nothing", "calc", `(${wait}) > now`]) !== "true") {
      throw new OperationError("INVALID_STATUS", "Waiting requires an open task and a future wait date.");
    }
  }
  if (status === "recurring") {
    if ((!open && task.status !== "recurring") || task.parent || !(due ?? task.due)?.trim() || !(recur ?? task.recur)?.trim()) {
      throw new OperationError("INVALID_STATUS", "A recurring template requires an open task, a due date and a recurrence pattern.");
    }
  } else if (status && recur?.trim()) {
    throw new OperationError("INVALID_STATUS", "Omit status or use recurring when setting a recurrence pattern.");
  }
  if (status === "pending") {
    if (task.status === "recurring" || (task.recur && !task.parent)) {
      throw new OperationError("INVALID_STATUS", "A recurring template cannot be reopened as an ordinary task.");
    }
    if (wait || (wait === undefined && task.wait && parseTaskwarriorDate(task.wait).getTime() > Date.now())) {
      throw new OperationError("INVALID_STATUS", "Clear wait explicitly when returning a deferred task to pending.");
    }
  }
}

export async function modifyTask(args: ModifyTaskRequest): Promise<TaskWarriorTask> {
  const { uuid: requestedUuid, ...modifications } = args;
  const uuid = requestedUuid.toLowerCase();
  if (!hasModifications(modifications)) throw new OperationError("EMPTY_MODIFICATION", "Supply at least one modification.");
  const existingTask = await getTaskByUuid(uuid);
  await validateStatus(args, existingTask);
  const commandArgs: string[] = [];
  let nextDepends: string[] | undefined;

  // Taskwarrior derives these states from wait and recur. A bare status:recurring
  // can cause Taskwarrior to delete the task on its next maintenance pass.
  if (modifications.status && modifications.status !== "waiting" && modifications.status !== "recurring") {
    commandArgs.push(`status:${modifications.status}`);
  }
  if (modifications.due !== undefined) {
    commandArgs.push(`due:${modifications.due}`);
  }
  if (modifications.priority !== undefined) {
    commandArgs.push(`priority:${modifications.priority}`);
  }
  if (modifications.project !== undefined) {
    commandArgs.push(`project:${modifications.project}`);
  }
  if (
    (modifications.addTags && modifications.addTags.length > 0) ||
    (modifications.removeTags && modifications.removeTags.length > 0)
  ) {
    commandArgs.push(
      tagAssignmentArg(
        mergeTags(existingTask.tags, modifications.addTags, modifications.removeTags),
      ),
    );
  }

  for (const field of ["estimated_minutes", "waiting_for", "follow_up"] as const) {
    if (modifications[field] !== undefined) commandArgs.push(`${field}:${modifications[field] ?? ""}`);
  }

  // GTD fields
  if (modifications.scheduled !== undefined) {
    commandArgs.push(`scheduled:${modifications.scheduled}`);
  }
  if (modifications.wait !== undefined) {
    commandArgs.push(`wait:${modifications.wait}`);
  }
  if (modifications.until !== undefined) {
    commandArgs.push(`until:${modifications.until}`);
  }
  if (modifications.context !== undefined) {
    commandArgs.push(`context:${modifications.context}`);
  }
  if (modifications.energy !== undefined) {
    commandArgs.push(`energy:${modifications.energy}`);
  }
  if (modifications.parent !== undefined) {
    commandArgs.push(`mcp_parent:${modifications.parent.toLowerCase()}`);
  }

  // Recurring/Habit fields
  if (modifications.recur !== undefined) {
    commandArgs.push(`recur:${modifications.recur}`);
  }

  // Handle dependencies
  if (
    (modifications.addDepends && modifications.addDepends.length > 0) ||
    (modifications.removeDepends && modifications.removeDepends.length > 0)
  ) {
    const currentDepends = (existingTask.depends ?? []).map(id => id.toLowerCase());
    const depsToRemove = new Set(modifications.removeDepends?.map(id => id.toLowerCase()));
    nextDepends = currentDepends.filter((dep) => !depsToRemove.has(dep));

    for (const dependency of modifications.addDepends?.map(id => id.toLowerCase()) ?? []) {
      if (!depsToRemove.has(dependency) && !nextDepends.includes(dependency)) {
        nextDepends.push(dependency);
      }
    }
  }

  if (nextDepends !== undefined) {
    commandArgs.push("depends:");
    if (nextDepends.length) commandArgs.push(`depends:${nextDepends.join(",")}`);
  }
  if (modifications.description !== undefined) commandArgs.push("--", modifications.description);
  if (commandArgs.length) await executeTaskWarriorCommandRaw([...GTD_CONFIGURATION, uuid, "modify", ...commandArgs]);
  const updated = await getTaskByUuid(uuid, { initializeRecurrence: !!args.recur });
  if (args.status) {
    const matches = args.status === "waiting"
      ? (updated.status === "waiting" || updated.status === "pending") && !!updated.wait && parseTaskwarriorDate(updated.wait).getTime() > Date.now()
      : updated.status === args.status;
    if (!matches) throw new OperationError("STATUS_MISMATCH", `Requested ${args.status}, got ${updated.status}. Inspect task ${uuid} before retrying.`);
  }
  return updated;
}

export const modifyTaskHandler = (args: ModifyTaskRequest, toolName = "modifyTask") => operationResult(toolName, () => modifyTask(args));
