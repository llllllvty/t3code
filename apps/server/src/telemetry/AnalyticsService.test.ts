import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { AnalyticsService, layer } from "./AnalyticsService.ts";

it.effect("never queues usage or feedback, even without an opt-out", () =>
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService;
    assert.isFalse(yield* analytics.record("server.started"));
    assert.isFalse(yield* analytics.record("agent.feedback", {}, { anonymous: true }));
    yield* analytics.recordOwners([], "client");
    yield* analytics.flush;
  }).pipe(Effect.provide(layer)),
);
