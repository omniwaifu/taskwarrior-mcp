import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const hasTask = spawnSync("task", ["--version"], { stdio: "ignore" }).status === 0;

// Run against source under Bun in the usual suite; the same test also runs
// against the shipped Node bundle with MCP_TEST_COMMAND/MCP_TEST_ENTRY.
const integration = hasTask ? test : test.skip;

async function withServer(
  run: (client: Client, env: Record<string, string>, directory: string) => Promise<void>,
  taskShim?: string,
) {
  const directory = mkdtempSync(join(tmpdir(), "mcp-zod4-"));
  const taskrc = join(directory, "taskrc");
  mkdirSync(join(directory, "data"));
  writeFileSync(taskrc, `data.location=${join(directory, "data")}\nconfirmation=no\nverbose=nothing\njson.array=on\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== undefined)) as Record<string, string>;
  env.TASKRC = taskrc;
  env.TASKDATA = join(directory, "data");
  env.TASK_BIN = "task";
  if (taskShim) {
    env.TASK_BIN = join(directory, "task-shim");
    writeFileSync(env.TASK_BIN, taskShim, { mode: 0o755 });
  }
  const transport = new StdioClientTransport({
    command: process.env.MCP_TEST_COMMAND ?? process.execPath,
    args: [resolve(process.env.MCP_TEST_ENTRY ?? "src/index.ts")],
    env,
    stderr: "pipe",
  });
  let diagnostics = "";
  transport.stderr?.on("data", chunk => { diagnostics += String(chunk); });
  const client = new Client({ name: "zod-compatibility-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    await run(client, env, directory);
  } catch (error) {
    console.error(diagnostics);
    throw error;
  } finally {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

integration("stdio schemas advertise bounds and validation precedes Taskwarrior writes", () =>
  withServer(async (client, env) => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(27);
    const schema = (name: string) => tools.find(tool => tool.name === name)!.inputSchema;
    const add = schema("add_task");
    expect(add.required).toContain("description");
    expect(add.required).not.toContain("tags");
    expect(add.properties!.tags).toMatchObject({ type: "array", maxItems: 64 });
    expect(add.properties!.depends).toMatchObject({ type: "array", maxItems: 128 });
    expect(add.properties!.annotations).toMatchObject({ type: "array", maxItems: 64 });
    expect(schema("batch_modify_tasks").properties!.uuids).toMatchObject({ maxItems: 100 });
    expect(schema("create_project_tree").properties!.tasks).toMatchObject({ maxItems: 100 });

    function checkArrayBounds(value: unknown): void {
      if (!value || typeof value !== "object") return;
      const node = value as Record<string, unknown>;
      if (node.type === "array") expect(typeof node.maxItems).toBe("number");
      for (const child of Object.values(node)) checkArrayBounds(child);
    }
    for (const tool of tools) checkArrayBounds(tool.inputSchema);

    const rejected = await client.callTool({ name: "add_task", arguments: {
      description: "must not be created", tags: Array(65).fill("tag"),
    } });
    expect(rejected.isError).toBe(true);
    const untouched = spawnSync("task", ["export"], { env, encoding: "utf8" });
    expect(untouched.status).toBe(0);
    expect(JSON.parse(untouched.stdout)).toEqual([]);

    const mutations = new Set([
      "add_task", "modify_task", "batch_modify_tasks", "create_project_tree", "quick_capture",
      "process_inbox_item", "delete_task", "add_annotation", "remove_annotation", "mark_task_done",
      "start_task", "stop_task", "add_dependency", "remove_dependency",
    ]);
    for (const tool of tools) {
      expect(tool.outputSchema?.properties?.status).toBeDefined();
      expect(tool.annotations?.readOnlyHint).toBe(!mutations.has(tool.name));
      expect(tool.annotations?.destructiveHint).toBe(mutations.has(tool.name));
    }
    expect(schema("batch_modify_tasks").properties?.modifications).toMatchObject({ additionalProperties: false });
    expect(schema("create_project_tree").properties?.tasks).toMatchObject({ items: { additionalProperties: false } });
    const added = await client.callTool({ name: "add_task", arguments: { description: "disposable MCP test", tags: ["inbox"] } });
    expect(added.isError).not.toBe(true);
    expect(added.structuredContent).toMatchObject({ status: "success", data: { description: "disposable MCP test" } });

    const listed = await client.callTool({ name: "list_tasks", arguments: { tags: ["inbox"] } });
    expect(listed.isError).not.toBe(true);
    const tasks = JSON.parse((listed.content as { text: string }[])[0].text);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].description).toBe("disposable MCP test");
    expect(schema("list_tasks").additionalProperties).toBe(false);
    // An unknown argument must fail loudly, not be stripped into an unfiltered export.
    const unknownArgument = await client.callTool({ name: "list_tasks", arguments: { filter: "project:Nothing" } });
    expect(unknownArgument.isError).toBe(true);
    const modified = await client.callTool({ name: "modify_task", arguments: {
      uuid: tasks[0].uuid, addTags: ["next"], removeTags: ["inbox"],
    } });
    expect(modified.isError).not.toBe(true);
    const final = spawnSync("task", ["export"], { env, encoding: "utf8" });
    expect(final.status).toBe(0);
    expect(JSON.parse(final.stdout)[0].tags).toEqual(["next"]);
    const missing = await client.callTool({ name: "modify_task", arguments: { uuid: "00000000-0000-0000-0000-000000000000", project: "Missing" } });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({ status: "error", error: { code: "TASK_NOT_FOUND" } });
    const capture = await client.callTool({ name: "quick_capture", arguments: { description: "Feature workflow" } });
    const captured = (capture.structuredContent!.data as { uuid: string });
    const clarified = await client.callTool({ name: "process_inbox_item", arguments: { uuid: captured.uuid, action: "waiting", waiting_for: "Reviewer", follow_up: "2000-01-01", estimated_minutes: 20 } });
    expect(clarified.structuredContent).toMatchObject({ status: "success", data: { task: { waiting_for: "Reviewer", estimated_minutes: 20 } } });
    const queried = await client.callTool({ name: "query_tasks", arguments: { waiting_for: "Reviewer", limit: 1 } });
    expect(queried.structuredContent).toMatchObject({ status: "success", data: { page: { total: 1, returned: 1, has_more: false } } });
    const tree = await client.callTool({ name: "get_task_tree", arguments: { uuid: captured.uuid } });
    expect(tree.structuredContent).toMatchObject({ status: "success", data: { metadata: { returned: 1, truncated: false } } });
    const health = await client.callTool({ name: "get_server_status", arguments: {} });
    expect(health.structuredContent).toMatchObject({ status: "success" });

    const deleted = await client.callTool({ name: "delete_task", arguments: { uuid: tasks[0].uuid, skipConfirmation: true } });
    expect(deleted.isError).not.toBe(true);
    const afterDelete = spawnSync("task", [tasks[0].uuid, "export"], { env, encoding: "utf8" });
    expect(JSON.parse(afterDelete.stdout)[0].status).toBe("deleted");
  }), 15000);

integration("invalid nested edits, empty modifications and blank inputs fail before writing", () =>
  withServer(async (client, env) => {
    const seed = await client.callTool({ name: "quick_capture", arguments: { description: "Canary" } });
    const { uuid } = seed.structuredContent!.data as { uuid: string };
    const invalid = [
      { name: "batch_modify_tasks", arguments: { uuids: [uuid], modifications: { add_tags: ["next"], priority: "H" } } },
      { name: "batch_modify_tasks", arguments: { uuids: [uuid], modifications: {} } },
      { name: "batch_modify_tasks", arguments: { uuids: [uuid], modifications: { removeDepends: [] } } },
      { name: "modify_task", arguments: { uuid } },
      { name: "create_project_tree", arguments: { project_name: "Test", project_description: "Root",
        tasks: [{ description: "A" }, { description: "B", depends_on: [0] }] } },
      { name: "process_inbox_item", arguments: { uuid, action: "project", project: "   " } },
      { name: "add_task", arguments: { description: "No partial writes", annotations: ["ok", ""] } },
    ];
    for (const request of invalid) expect((await client.callTool(request)).isError).toBe(true);
    const tasks = JSON.parse(spawnSync("task", ["export"], { env, encoding: "utf8" }).stdout);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ uuid, description: "Canary", tags: ["inbox"] });
    expect(tasks[0].priority).toBeUndefined();
  }), 15000);

integration("a failed follow-up exposes persisted progress in structuredContent", () =>
  withServer(async (client, env) => {
    const result = await client.callTool({ name: "add_task", arguments: {
      description: "Keep", annotations: ["first", "simulate-failure", "never"],
    } });
    expect(result.isError).toBe(true);
    const persisted = JSON.parse(spawnSync("task", ["export"], { env, encoding: "utf8" }).stdout);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].annotations.map(note => note.description)).toEqual(["first"]);
    expect(result.structuredContent).toMatchObject({
      status: "error", error: { code: "TASK_PARTIALLY_CREATED" },
      data: { created_uuid: persisted[0].uuid, completed_annotations: 1, failed_step: "annotation", failed_annotation_index: 1 },
    });
  }, `#!/bin/sh
for arg do
  if [ "$arg" = simulate-failure ]; then echo "Annotation rejected" >&2; exit 1; fi
done
exec task "$@"
`), 15000);

integration("MCP cancellation stops queued deletion and further project writes", () =>
  withServer(async (client, env, directory) => {
    const added = await client.callTool({ name: "add_task", arguments: { description: "Keep me" } });
    const { uuid } = added.structuredContent!.data as { uuid: string };
    const project = new AbortController();
    const deletion = new AbortController();
    const first = client.callTool({ name: "create_project_tree", arguments: {
      project_name: "Test", project_description: "Gate", tasks: [{ description: "Do not start" }],
    } }, undefined, { signal: project.signal });
    try {
      // The test wrapper pauses after creating the root. No wall-clock race
      // between a fast Taskwarrior command and a cancellation notification.
      const deadline = Date.now() + 5000;
      while (!existsSync(join(directory, "started")) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(join(directory, "started"))).toBe(true);
      const second = client.callTool({ name: "delete_task", arguments: { uuid, skipConfirmation: true } },
        undefined, { signal: deletion.signal });
      await client.ping();
      deletion.abort(new Error("cancel delete"));
      project.abort(new Error("cancel project"));
      const outcomes = await Promise.allSettled([first, second]);
      expect(outcomes.map(outcome => outcome.status)).toEqual(["rejected", "rejected"]);
      await client.ping();
    } finally {
      writeFileSync(join(directory, "release"), "");
    }
    const listed = await client.callTool({ name: "list_tasks", arguments: {} });
    expect(listed.isError).not.toBe(true);
    const tasks = JSON.parse(spawnSync("task", ["export"], { env, encoding: "utf8" }).stdout);
    expect(tasks.map(task => task.description).sort()).toEqual(["Gate", "Keep me"]);
    expect(tasks.find(task => task.uuid === uuid).status).toBe("pending");
  }, `#!/bin/sh
for arg do
  if [ "$arg" = Gate ]; then
    task "$@" || exit 1
    touch "$TASKDATA/../started"
    count=0
    while [ ! -f "$TASKDATA/../release" ] && [ "$count" -lt 500 ]; do
      sleep 0.02
      count=$((count+1))
    done
    exit 0
  fi
done
exec task "$@"
`), 15000);

integration("failed readback includes the UUID for a task or partially created project", () =>
  withServer(async (client, env) => {
    const task = await client.callTool({ name: "add_task", arguments: { description: "Saved" } });
    const tree = await client.callTool({ name: "create_project_tree", arguments: {
      project_name: "Project", project_description: "Root", tasks: [{ description: "Skipped" }],
    } });
    const records = JSON.parse(spawnSync("task", ["export"], { env, encoding: "utf8" }).stdout);
    expect(records).toHaveLength(2);
    expect(task.isError).toBe(true);
    expect(task.structuredContent?.data).toMatchObject({
      failed_step: "readback", completed_annotations: 0,
      created_uuid: records.find(record => record.description === "Saved").uuid,
    });
    expect(tree.isError).toBe(true);
    expect(tree.structuredContent?.data).toMatchObject({
      project_uuid: records.find(record => record.description === "Root").uuid,
      metadata: { total: 1 }, tasks: [],
    });
  }, `#!/bin/sh
for arg do
  if [ "$arg" = export ]; then echo "Read failed" >&2; exit 1; fi
done
exec task "$@"
`), 15000);
