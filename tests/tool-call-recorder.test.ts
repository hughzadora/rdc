import { describe, expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createToolCallRecorder } from "../src/tunnel/tool-call-recorder.js";
import type { ActivityEvent } from "../src/contracts/events.js";

function harness(options: Parameters<typeof createToolCallRecorder>[0] = {}) {
  const events: ActivityEvent[] = [];
  const recorder = createToolCallRecorder({
    generation: "generation-test",
    append: (event) => {
      events.push(event);
      return true;
    },
    ...options,
  });
  return { recorder, events };
}

const request = (id: string | number) => ({
  id,
  method: "tools/call",
  params: { name: "read_file", arguments: {} },
});

describe("tool call recorder", () => {
  test("matches concurrent numeric and string IDs independently and records out-of-order results", () => {
    let clock = 10;
    const { recorder, events } = harness({ now: () => clock });
    recorder.receive(request(1));
    recorder.receive(request("1"));
    clock = 30;
    recorder.respond({ id: "1", result: {} });
    clock = 45;
    recorder.respond({ id: 1, result: { isError: true } });
    expect(
      events
        .filter((event) => event.phase === "completed")
        .map((event) => [event.jsonRpcId, event.outcome, event.elapsedMs]),
    ).toEqual([
      ["1", "local_succeeded", 20],
      [1, "local_failed", 35],
    ]);
  });

  test("rejects duplicate IDs, ignores late responses, and preserves distinct string IDs", () => {
    const { recorder, events } = harness();
    recorder.receive(request(3));
    recorder.receive(request(3));
    recorder.receive(request("3"));
    recorder.respond({ id: 3, result: {} });
    recorder.respond({ id: "3", result: {} });
    expect(events.filter((event) => event.errorCode === "duplicate_request_id")).toHaveLength(2);
    expect(events.filter((event) => event.phase === "completed")).toHaveLength(1);
    expect(recorder.pendingCount()).toBe(0);
  });

  test("records timeout and ignores the late response", async () => {
    let timeoutCallback: (() => void) | undefined;
    const { recorder, events } = harness({
      timeoutMs: 15 * 60 * 1000,
      schedule: (callback) => {
        timeoutCallback = callback;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: () => {},
    });
    recorder.receive(request("late"));
    timeoutCallback!();
    recorder.respond({ id: "late", result: {} });
    expect(
      events.some(
        (event) => event.errorCode === "pending_timeout" && event.outcome === "interrupted_unknown",
      ),
    ).toBe(true);
    expect(
      events.filter(
        (event) => event.outcome === "local_succeeded" || event.outcome === "local_failed",
      ),
    ).toHaveLength(0);
  });

  test("rejects calls at the configured pending capacity", () => {
    const { recorder, events } = harness({ capacity: 1 });
    recorder.receive(request(1));
    recorder.receive(request(2));
    expect(recorder.pendingCount()).toBe(1);
    expect(
      events.some(
        (event) => event.errorCode === "pending_capacity" && event.outcome === "rejected",
      ),
    ).toBe(true);
    recorder.close();
  });

  test("marks child closure as unknown under its generation", () => {
    const { recorder, events } = harness({ generation: "child-generation" });
    recorder.receive(request(1));
    recorder.close();
    expect(events.at(-1)).toMatchObject({
      generation: "child-generation",
      errorCode: "child_restarted",
      outcome: "interrupted_unknown",
    });
    expect(recorder.pendingCount()).toBe(0);
  });

  test("masks the home directory and sensitive descendants with or without HOME override", () => {
    const home = join(tmpdir(), "rdc-home-fixture");
    for (const { path, expected } of [
      { path: home, expected: "~" },
      { path: join(home, "project/file"), expected: "~/project/file" },
      { path: join(home, ".env/private"), expected: "~/[redacted]" },
    ]) {
      const { recorder, events } = harness({ home });
      recorder.receive({
        id: "home",
        method: "tools/call",
        params: { name: "read_file", arguments: { path } },
      });
      expect(events[0]?.target).toBe(expected);
      recorder.close();
    }
  });

  test("masks SSH keys, cloud credential roots, and private-key filenames", () => {
    const home = join(tmpdir(), "rdc-sensitive-targets");
    for (const path of [
      join(home, ".ssh", "id_ed25519"),
      join(home, ".aws", "credentials"),
      join(home, "keys", "private-key.pem"),
      join(home, ".gnupg", "secring.gpg"),
    ]) {
      const { recorder, events } = harness({ home });
      recorder.receive({
        id: "sensitive",
        method: "tools/call",
        params: { name: "read_file", arguments: { path } },
      });
      expect(events[0]?.target).toBe("[sensitive path]");
      expect(JSON.stringify(events)).not.toContain("id_ed25519");
      expect(JSON.stringify(events)).not.toContain("credentials");
      expect(JSON.stringify(events)).not.toContain("private-key");
      recorder.close();
    }
  });

  test("falls back to the OS home directory when HOME is unset", () => {
    const previous = process.env.HOME;
    try {
      delete process.env.HOME;
      const { recorder, events } = harness();
      recorder.receive({
        id: "home-fallback",
        method: "tools/call",
        params: { name: "read_file", arguments: { path: `${homedir()}/project/file` } },
      });
      expect(events[0]?.target).toBe("~/project/file");
      recorder.close();
    } finally {
      if (previous === undefined) delete process.env.HOME;
      else process.env.HOME = previous;
    }
  });

  test("normalizes trailing slashes and avoids rewriting unrelated paths for root HOME", () => {
    const home = join(tmpdir(), "rdc-home-trailing");
    for (const { target, expected } of [
      { target: home, expected: "~" },
      { target: `${home}/project/file`, expected: "~/project/file" },
    ]) {
      const { recorder, events } = harness({ home: `${home}/` });
      recorder.receive({
        id: "trailing-home",
        method: "tools/call",
        params: { name: "read_file", arguments: { path: target } },
      });
      expect(events[0]?.target).toBe(expected);
      recorder.close();
    }
    const { recorder, events } = harness({ home: "/" });
    recorder.receive({
      id: "root-home",
      method: "tools/call",
      params: { name: "read_file", arguments: { path: "/var/log/app" } },
    });
    expect(events[0]?.target).toBe("/var/log/app");
    recorder.close();
  });

  test("treats an empty configured home as unset", () => {
    const { recorder, events } = harness({ home: "" });
    recorder.receive({
      id: "empty-home",
      method: "tools/call",
      params: { name: "read_file", arguments: { path: `${homedir()}/project/file` } },
    });
    expect(events[0]?.target).toBe("~/project/file");
    recorder.close();
  });

  test("emits a monotonic loss marker after journal drops", () => {
    const events: ActivityEvent[] = [];
    let allow = false;
    const recorder = createToolCallRecorder({
      generation: "generation-loss",
      append: (event) => {
        if (allow) events.push(event);
        return allow;
      },
    });
    recorder.receive(request(1));
    allow = true;
    recorder.receive(request(2));
    const seq = events.map(({ seq }) => seq);
    expect(
      events.some(
        (event) => event.errorCode === "activity_events_dropped" && event.progressCount === 1,
      ),
    ).toBe(true);
    expect(seq.every((value, index) => index === 0 || seq[index - 1]! < value)).toBe(true);
    recorder.close();
  });
});

test("a bounded response retains local success separately from delivery", () => {
  const { recorder, events } = harness();
  recorder.receive(request(1));
  recorder.deliveryFailed(recorder.respond({ id: 1, result: {} }), "response_budget_exceeded");
  expect(events.map((e) => e.outcome)).toEqual(["received", "local_succeeded", "delivery_unknown"]);
  expect(events.at(-1)?.errorCode).toBe("response_budget_exceeded");
});

test("records bounded move and multi-read targets without payload or terminal control leakage", () => {
  const home = join(tmpdir(), "test-home");
  const { recorder, events } = harness({ home });
  recorder.receive({
    id: 1,
    method: "tools/call",
    params: {
      name: "move_file",
      arguments: {
        source: join(home, "input"),
        destination: join(home, "output"),
        content: "PRIVATE_SENTINEL",
      },
    },
  });
  recorder.receive({
    id: 2,
    method: "tools/call",
    params: {
      name: "read_multiple_files",
      arguments: {
        paths: [
          "/tmp/report",
          "/tmp/auth.json",
          "https://host/?PRIVATE_SENTINEL",
          "/tmp/\u001b[2J",
        ],
      },
    },
  });
  expect(events[0]?.target).toBe("~/input, ~/output");
  expect(events[1]?.target).toContain("/tmp/report");
  expect(events[1]?.target).not.toContain("\u001b");
  expect(JSON.stringify(events)).not.toContain("PRIVATE_SENTINEL");
  expect(JSON.stringify(events)).not.toContain("auth.json");
  recorder.close();
});

test("unrelated argument names never enter activity targets", () => {
  const { recorder, events } = harness();
  for (const name of ["get_config", "unknown", "read_file", "start_process"]) {
    recorder.receive({
      id: name,
      method: "tools/call",
      params: {
        name,
        arguments: {
          source: "PRIVATE_SENTINEL",
          paths: ["PRIVATE_SENTINEL"],
          command: "PRIVATE_SENTINEL",
        },
      },
    });
  }
  expect(JSON.stringify(events)).not.toContain("PRIVATE_SENTINEL");
  recorder.close();
});
