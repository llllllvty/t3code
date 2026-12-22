import type { AnyRouter } from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { setLocale } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { RELEASED_COMPLETION_GRACE_MS } from "./ThreadNotificationCoordinator.logic";

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  toast: vi.fn(),
  closeToast: vi.fn(),
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  sound: vi.fn(),
  unlock: vi.fn(),
  badge: vi.fn(),
  settingsListeners: new Set<() => void>(),
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.toast as never,
      close: state.closeToast as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: string) => shellAtom(id)) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      // Read lazily: the factory runs before this module's own bindings exist.
      get identitiesAtom() {
        return identitiesAtom as never;
      },
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
    },
  };
});
vi.mock(import("../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      get projectsAtom() {
        return projectsAtom as never;
      },
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  subscribeClientSettings: ((listener: () => void) => {
    state.settingsListeners.add(listener);
    return () => state.settingsListeners.delete(listener);
  }) as never,
  getClientSettings: (() => ({
    notificationMode: state.mode,
    inAppNotificationsEnabled: state.inApp,
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: state.unlock,
  setNotificationBadge: state.badge,
}));

import { useUiStateStore } from "../uiStateStore";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";

let registry: AtomRegistry.AtomRegistry;
const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>([]);
const noRequestsAtom = Atom.make(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
const identitiesAtom = Atom.make([
  { environmentId: "one", label: "Workstation" },
  { environmentId: "two", label: "Test machine" },
]);
const projectsAtom = Atom.make(
  ["project", "other"].map((id) => ({
    id,
    environmentId: "one",
    title: id,
    workspaceRoot: `/repo/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-09-13T07:00:00.000Z",
    updatedAt: "2026-09-13T07:00:00.000Z",
    scripts: [],
  })),
);
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  title: "Test thread",
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingRequestId: "request-1",
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function toV2ThreadShell(input: typeof thread) {
  const latestTurn = input.latestTurn;
  return {
    id: input.id,
    projectId: "project",
    title: input.title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: input.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: latestTurn.turnId,
    activeRunId: null,
    status:
      latestTurn.state === "completed"
        ? "completed"
        : latestTurn.state === "error" || input.session?.status === "error"
          ? "failed"
          : "running",
    pendingRuntimeRequest: input.hasPendingUserInput
      ? { id: input.pendingRequestId, kind: "user_input", createdAt: SHELL_NOW }
      : input.hasPendingApprovals
        ? { id: input.pendingRequestId, kind: "command", createdAt: SHELL_NOW }
        : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    latestRunRequestedAt: SHELL_NOW,
    latestRunStartedAt: SHELL_NOW,
    latestRunCompletedAt: latestTurn.completedAt
      ? DateTime.makeUnsafe(latestTurn.completedAt)
      : undefined,
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function shell(overrides: Partial<typeof thread> = {}, ...others: Partial<typeof thread>[]) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) =>
        toV2ThreadShell({ ...thread, ...override }),
      ),
    }),
  };
}
// The mocked modules read `state` and the focus flags, so every test resets them before
// starting the service.
async function setup() {
  // The coordinator runs without render(), which normally selects the test locale.
  await setLocale("en");
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  state.mode = "notifications";
  state.inApp = false;
  state.settingsListeners.clear();
  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  stack.defer(() => useUiStateStore.setState({ sidebarProjectScopeKeys: [] }));
  registry.set(environmentIdsAtom, ["one", "two"]);
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const routeListeners = new Set<() => void>();
  const route = { params: {} as Record<string, string> };
  const router = {
    state: { matches: [route] },
    navigate: state.navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;
  return {
    start: () => {
      stack.defer(startThreadNotifications(testRegistry, router));
    },
    setEnvironmentIds: (ids: ReadonlyArray<string>) => testRegistry.set(environmentIdsAtom, ids),
    openThread: (environmentId: string, threadId: string) => {
      route.params = { environmentId, threadId };
      for (const listener of routeListeners) listener();
    },
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it.each(["hasPendingApprovals"] as const)(
  "badges %s and clears when notifications are disabled",
  async (flag) => {
    await using app = await setup();
    app.start();
    state.shells.set("one", shell({ [flag]: true }));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
    });
    state.mode = "sound";
    app.changeSettings();
    expect(state.badge).toHaveBeenLastCalledWith(0);
    expect(notification.close).toHaveBeenCalled();
  },
);

it.each(["hasPendingApprovals"] as const)(
  "notifies once per %s request, not again as queued runs start behind it",
  async (flag) => {
    await using app = await setup();
    app.start();
    const waiting = (turnId: string, pendingRequestId: string) =>
      shell({
        [flag]: true,
        pendingRequestId,
        latestTurn: { turnId, state: "running", completedAt: null },
      });
    state.shells.set("one", waiting("turn-1", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-2"));
    const title = flag === "hasPendingApprovals" ? "Approval needed" : "Input needed";
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([title, title]);
  },
);

it.each([false])(
  "presents one completion when a monitor ends with a final wake (disconnected: %s)",
  async (disconnect) => {
    await using app = await setup();
    using _timers = fakeTimers();
    state.mode = "notifications-and-sound";
    app.start();
    const watching = (
      turnId: string,
      turnState: string,
      completedAt: string | null,
      latestRunBackgroundWake: boolean,
      pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "monitor" }>,
    ) => ({
      status: "live",
      snapshot: Option.some({
        threads: [
          {
            ...toV2ThreadShell({
              ...thread,
              latestTurn: { turnId, state: turnState, completedAt },
            }),
            latestRunBackgroundWake,
            pendingBackgroundTasks,
          },
        ],
      }),
    });
    const monitor = [{ taskId: "watch", kind: "monitor" as const }];
    const titles = () => TestNotification.sent.map(({ title }) => title);
    state.shells.set(
      "one",
      watching("turn", "completed", "2026-09-13T07:00:01.000Z", false, monitor),
    );
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(titles()).toEqual(["Test thread"]);

    state.shells.set("one", watching("wake", "running", null, true, monitor));
    state.shells.set(
      "one",
      watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, monitor),
    );
    expect(titles()).toEqual(["Test thread"]);

    // The adapter drains the roster before the final wake starts.
    state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []));
    expect(titles()).toEqual(["Test thread"]);
    if (disconnect) {
      state.shells.set("one", {
        ...watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []),
        status: "cached",
      });
      vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
      expect(titles()).toEqual(["Test thread"]);
    }

    state.shells.set("one", watching("final", "running", null, false, []));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    state.shells.set("one", watching("final", "completed", "2026-09-13T07:00:11.000Z", false, []));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
    expect(titles()).toEqual(["Test thread", "Test thread"]);
    expect(state.sound).toHaveBeenCalledTimes(2);
  },
);

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies for offline completion and %s once across reconnects",
  async (flag) => {
    await using app = await setup();
    const asking = { id: "asking", hasPendingApprovals: true };
    const offline = { id: "offline", [flag]: true };
    const done = {
      id: "done",
      latestTurn: {
        turnId: "done-turn",
        state: "completed",
        completedAt: "2026-09-13T07:00:00.000Z",
      },
    };
    state.shells.set("one", shell({ id: "working" }, { id: "asking" }, { id: "offline" }, done));
    app.start();
    state.shells.set("one", shell({ id: "working" }, asking, { id: "offline" }, done));
    state.shells.set("one", {
      ...shell({ id: "working" }, asking, { id: "offline" }, done),
      status: "cached",
    });

    const completed = {
      id: "working",
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    };
    state.shells.set("one", {
      ...shell(completed, asking, offline, done),
      status: "synchronizing",
    });
    state.shells.set("one", shell(completed, asking, offline, done));

    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(3));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Test thread",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
    state.shells.set("one", { ...shell(completed, asking, offline, done), status: "cached" });
    state.shells.set("one", shell(completed, asking, offline, done));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Test thread",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
  },
);

it("closes a completion notification once the thread is read on another client", async () => {
  await using app = await setup();
  app.start();
  const completedAt = "2026-09-13T07:05:00.000Z";
  const completed = (lastVisitedAt: string | null) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId: "turn", state: "completed", completedAt },
          }),
          lastVisitedAt: lastVisitedAt === null ? null : DateTime.makeUnsafe(lastVisitedAt),
        },
      ],
    }),
  });
  state.shells.set("one", completed(null));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  state.shells.set("one", completed("2026-09-13T07:06:00.000Z"));
  expect(notification.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("gives each Windows notification for a thread its own tag and closes the previous one", async () => {
  await using app = await setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  app.start();
  const waiting = (pendingRequestId: string) =>
    shell({ hasPendingApprovals: true, pendingRequestId });
  state.shells.set("one", waiting("request-1"));
  state.shells.set("one", waiting("request-2"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  const [first, second] = TestNotification.sent;
  expect(second!.tag).not.toBe(first!.tag);
  expect(first!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  first!.dispatchEvent(new Event("click"));
  expect(state.navigate).not.toHaveBeenCalled();
  second!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
  });
});

it("keeps cross-project completions and their badge when switching filters without replay", async () => {
  await using app = await setup();
  state.mode = "notifications-and-sound";
  app.start();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread");
  expect(notification.options.body).toBe("Thread completed · project · Workstation");
  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  expect(notification.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.sound).toHaveBeenCalledTimes(1);
  notification.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "one", threadId: "thread" },
  });
});

it("keeps an actionable cross-project toast until the thread is opened", async () => {
  await using app = await setup();
  focused = true;
  state.inApp = true;
  state.toast.mockReturnValueOnce("completion");
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
  const toast = state.toast.mock.calls[0]![0];
  expect(toast).toMatchObject({
    title: "Test thread",
    description: "Thread completed · project · Workstation",
    timeout: 0,
  });
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.navigate).not.toHaveBeenCalled();
  app.openThread("two", "thread");
  expect(state.closeToast).not.toHaveBeenCalled();
  expect(toast).not.toHaveProperty("actionProps");
  toast.data.cardAction.onClick();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "one", threadId: "thread" },
  });
  expect(state.closeToast).toHaveBeenCalledWith("completion");
});

it("still scopes approval requests to selected projects", async () => {
  await using app = await setup();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  state.shells.set(
    "two",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent.map((item) => item.title)).toEqual(["Test thread"]);
});

it("notifies like the sidebar when the filtered project has not loaded", async () => {
  await using app = await setup();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["offline:/repo/elsewhere"] });
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Test thread"]);
});

it.each([true, false])("shows one completion for the open thread (focused: %s)", async (front) => {
  await using app = await setup();
  state.inApp = true;
  focused = front;
  app.openThread("one", "thread");
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  if (front) {
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.toast.mock.calls[0]?.[0]).toMatchObject({
      title: "Test thread",
      description: "Thread completed · project · Workstation",
    });
    expect(state.toast.mock.calls[0]?.[0]).not.toHaveProperty("actionProps");
    expect(state.toast.mock.calls[0]?.[0]).not.toHaveProperty("data.cardAction");
    expect(TestNotification.sent).toHaveLength(0);
  } else {
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(TestNotification.sent[0]?.title).toBe("Test thread");
    expect(state.toast).not.toHaveBeenCalled();
  }
});

it("announces a finished turn once while its background command remains stoppable", async () => {
  await using app = await setup();
  app.start();
  const finished = toV2ThreadShell({
    ...thread,
    latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
  });
  const publish = (running: boolean) =>
    state.shells.set("one", {
      status: "live",
      snapshot: Option.some({
        threads: [
          {
            ...finished,
            pendingBackgroundTasks: running
              ? [{ taskId: "command", kind: "command", awaited: true }]
              : [],
          },
        ],
      }),
    });
  publish(true);
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent[0]?.options.body).toContain(
    "Turn finished · background command still running",
  );
  publish(false);
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  await vi.waitFor(() =>
    expect(TestNotification.sent.some((n) => n.title === "Approval needed")).toBe(true),
  );
  expect(TestNotification.sent).toHaveLength(2);
});

it("opens the clicked background thread even when focus comes first and a newer notification has the same thread ID on another machine", async () => {
  await using app = await setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  app.openThread("two", "previous");
  app.start();
  const done = shell({
    latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
  });
  state.shells.set("one", done);
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  state.shells.set("two", done);
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(state.badge).toHaveBeenLastCalledWith(2);
  const [first, second] = TestNotification.sent;
  focused = true;
  window.dispatchEvent(new Event("focus"));
  expect(state.badge).toHaveBeenLastCalledWith(0);
  expect(first!.close).not.toHaveBeenCalled();
  const click = new Event("click", { cancelable: true });
  first!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "one", threadId: "thread" },
  });
  expect(first!.close).toHaveBeenCalledTimes(1);
  expect(second!.options.body).toContain("Test machine");
  expect(second!.close).not.toHaveBeenCalled();
  first!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledTimes(1);
  second!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "two", threadId: "thread" },
  });
  expect(state.badge).toHaveBeenLastCalledWith(0);
});
