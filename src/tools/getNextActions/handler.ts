import { paginate } from "../../utils/pagination.js";
import { isActionable, isWaiting, matchesProject, taskStatuses, unmetDependencies } from "../../utils/actionability.js";
import type { GetNextActionsRequest } from "../../types/task.js";
import { executeTaskWarriorCommandJson } from "../../utils/taskwarrior.js";
import { generateInsights, type EnrichedResponse } from "../../utils/mcpResponseFormat.js";

/**
 * Get next actions - What can I do NOW?
 * This is the core LLM-optimized query tool for GTD workflow
 *
 * Filters for actionable tasks:
 * - Status: pending
 * - Not waiting (no wait date or wait date has passed)
 * - Not blocked (no unmet dependencies) unless include_blocked=true
 * - Optional: context, energy_level, time_available filters
 */
export async function handleGetNextActions(
  args: GetNextActionsRequest,
): Promise<EnrichedResponse> {
  const database = await executeTaskWarriorCommandJson([]);
  const statuses = taskStatuses(database);
  const energy = args.energy_level && { high: "H", medium: "M", low: "L" }[args.energy_level];
  const allTasks = database.filter(task => (task.status === "pending" || task.status === "waiting")
    && (!args.project || matchesProject(task, args.project)) && (!args.context || task.context === args.context) && (!energy || task.energy === energy));

  // Filter out waiting tasks (wait date in future)
  const now = new Date();
  let candidates = allTasks.filter(task => isActionable(task, now.getTime(), args.include_blocked, statuses));

  // Filter only explicit numeric minute estimates; urgency is not a duration.
  if (args.max_minutes !== undefined || args.time_available) {
    const timeMinutes = args.max_minutes ?? {
      "5min": 5,
      "15min": 15,
      "30min": 30,
      "1hour": 60,
      "2hours+": Infinity
    }[args.time_available!];

    candidates = candidates.filter(task => {
      const estimate = task.estimated_minutes ?? task.complexity;
      if (estimate !== undefined && estimate !== "") {
        const minutes = Number(estimate);
        if (Number.isFinite(minutes) && minutes >= 0) return minutes <= timeMinutes;
      }
      return args.include_unestimated === true;

    });
  }

  // Sort by urgency (descending)
  candidates.sort((a, b) => (b.urgency || 0) - (a.urgency || 0) || a.uuid.localeCompare(b.uuid));

  const ready = (task: typeof candidates[number]) => isActionable(task, now.getTime(), false, statuses);
  const allActionableCount = candidates.filter(ready).length;
  const page = paginate(candidates, args, { ...args, tool: "get_next_actions" });
  const returnedTasks = page.items;

  // Calculate metadata
  const blocked = allTasks.filter(t => unmetDependencies(t, statuses).length > 0).length;
  const waiting = allTasks.filter(task => isWaiting(task, now.getTime())).length;

  // Generate insights
  const insights = generateInsights(returnedTasks, {
    statuses,
    includeRecommendations: true,
    includeWarnings: true,
  });

  // Add specific recommendations
  if (returnedTasks.length === 0) {
    insights.summary = "No actionable tasks found";
    insights.recommendations = insights.recommendations || [];
    if (blocked > 0) {
      insights.recommendations.push(`${blocked} tasks are blocked by dependencies`);
    }
    if (waiting > 0) {
      insights.recommendations.push(`${waiting} tasks are waiting`);
    }
  } else {
    // Recommend starting with highest urgency
    const topTask = returnedTasks.find(ready);
    if (topTask?.urgency && topTask.urgency > 10) {
      insights.recommendations = insights.recommendations || [];
      insights.recommendations.unshift(
        `Start with "${topTask.description}" (urgency: ${topTask.urgency.toFixed(1)})`
      );
    }
  }

  // Build context grouping
  const contexts = Object.create(null) as { [key: string]: { count: number; high_priority: number } };
  for (const task of returnedTasks) {
    if (task.context) {
      if (!contexts[task.context]) {
        contexts[task.context] = { count: 0, high_priority: 0 };
      }
      contexts[task.context].count++;
      if (task.priority === 'H') {
        contexts[task.context].high_priority++;
      }
    }
  }

  const response: EnrichedResponse = {
    tasks: returnedTasks,
    page: page.page,
    metadata: {
      total: allTasks.length,
      actionable: allActionableCount,
      blocked,
      waiting,
    },
    insights,
    contexts: Object.keys(contexts).length > 0 ? contexts : undefined,
  };

  return response;
}
