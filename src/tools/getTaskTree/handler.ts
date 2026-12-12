import { resultCursor } from "../../utils/pagination.js";
import type { GetTaskTreeRequest, TaskWarriorTask } from "../../types/task.js";
import { executeTaskWarriorCommandJson } from "../../utils/taskwarrior.js";
import { isActionable, matchesProject, taskStatuses, unmetDependencies } from "../../utils/actionability.js";

export async function handleGetTaskTree(args: GetTaskTreeRequest) {
  if (!args.uuid && !args.project) throw new Error("Specify a root uuid or project to retrieve a task tree.");
  const database = await executeTaskWarriorCommandJson([]);
  const statuses = taskStatuses(database);
  const selected = database.filter(task => !args.project || matchesProject(task, args.project));
  const rootUuid = args.uuid?.toLowerCase();
  const byUuid = new Map(selected.map(task => [task.uuid, task]));
  if (rootUuid && !byUuid.has(rootUuid)) throw new Error("Root task not found in the selected project/database.");
  const children = new Map<string, TaskWarriorTask[]>();
  for (const task of selected) {
    if (!task.mcp_parent) continue;
    const parent = task.mcp_parent.toLowerCase();
    const group = children.get(parent) ?? [];
    group.push(task);
    children.set(parent, group);
  }
  const sort = (a: TaskWarriorTask, b: TaskWarriorTask) => a.description.localeCompare(b.description) || a.uuid.localeCompare(b.uuid);
  for (const group of children.values()) group.sort(sort);
  const roots = rootUuid ? [byUuid.get(rootUuid)!] :
    selected.filter(task => !task.mcp_parent || !byUuid.has(task.mcp_parent.toLowerCase())).sort(sort);
  const warnings = new Set<string>();
  const visited = new Set<string>();
  const maxDepth = args.depth ?? 10;
  const maxNodes = args.max_nodes ?? 200;
  type Entry = { task: TaskWarriorTask; depth: number };
  // Keep the original depth-first order within each depth range. Deeper
  // descendants follow all the roots and siblings in the current range.
  const ranges: Entry[][] = [];
  function traverse(root: TaskWarriorTask) {
    const stack = [{ task: root, depth: 0 }];
    while (stack.length) {
      const entry = stack.pop()!;
      const { task, depth } = entry;
      if (visited.has(task.uuid)) {
        warnings.add(`Hierarchy cycle at ${task.uuid}`);
        continue;
      }
      visited.add(task.uuid);
      const range = Math.floor(depth / (maxDepth + 1));
      (ranges[range] ??= []).push(entry);
      const descendants = children.get(task.uuid) ?? [];
      for (let i = descendants.length - 1; i >= 0; i--) {
        stack.push({ task: descendants[i], depth: depth + 1 });
      }
    }
  }
  roots.forEach(traverse);
  if (!rootUuid && visited.size < selected.length) {
    // A rootless component has one cycle. Start on it, even if a descendant
    // sorts first, so the descendant keeps its correct depth.
    for (let task of [...selected].sort(sort)) {
      if (visited.has(task.uuid)) continue;
      const path = new Set<string>();
      while (!path.has(task.uuid)) {
        path.add(task.uuid);
        task = byUuid.get(task.mcp_parent!.toLowerCase())!;
      }
      traverse(task);
    }
  }
  const ordered = ranges.flat();
  const { offset, encode } = resultCursor(ordered.map(entry => entry.task), args.cursor, {
    tool: "get_task_tree", uuid: rootUuid, project: args.project, depth: maxDepth,
    blockers: ordered.map(entry => unmetDependencies(entry.task, statuses)),
  });
  const nodes = [];
  const range = Math.floor((ordered[offset]?.depth ?? 0) / (maxDepth + 1));
  for (let i = offset; i < ordered.length && nodes.length < maxNodes; i++) {
    const { task, depth } = ordered[i];
    if (Math.floor(depth / (maxDepth + 1)) !== range) break;
    if (task.mcp_parent && !byUuid.has(task.mcp_parent.toLowerCase())) {
      warnings.add(`Parent ${task.mcp_parent} is missing or outside the selected project`);
    }
    nodes.push({ task, depth, children: (children.get(task.uuid) ?? []).map(child => child.uuid),
      blocked_by: unmetDependencies(task, statuses) });
  }
  const next = offset + nodes.length;
  const truncated = next < ordered.length;
  return {
    nodes, metadata: { returned: nodes.length, truncated,
      ...(truncated ? { next_cursor: encode(next) } : {}),
      completed: nodes.filter(node => node.task.status === "completed").length,
      actionable: nodes.filter(node => isActionable(node.task, Date.now(), false, statuses)).length },
    warnings: [...warnings],
  };
}
