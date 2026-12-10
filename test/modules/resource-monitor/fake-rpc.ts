import type {
  ResourceSample,
  ServerLink,
  SubscribeResult,
} from "../../../src/modules/resource-monitor/model/types";
import type { StoredValue } from "../../../src/shared/settings";
import type { SettingsRpc } from "../../../src/shared/settings-client";

export interface FakeRpc {
  readonly rpc: SettingsRpc;
  readonly calls: { subscribe: number; ack: number; unsubscribe: number };
  readonly inputs: readonly StoredValue[];
  emit(sample: ResourceSample): void;
  answer(history: readonly ResourceSample[], servers: readonly ServerLink[]): void;
  failSubscribe(): void;
}

export function fakeRpc(): FakeRpc {
  const listeners = new Set<(event: { data: unknown }) => void>();
  const calls = { subscribe: 0, ack: 0, unsubscribe: 0 };
  const inputs: StoredValue[] = [];
  let reply: SubscribeResult = { history: [], servers: [] };
  let failure: Error | undefined;
  const rpc = {
    "resources.subscribe": (input: StoredValue) => {
      calls.subscribe += 1;
      inputs.push(input);
      return failure === undefined ? Promise.resolve(reply) : Promise.reject(failure);
    },
    "resources.ack": () => {
      calls.ack += 1;
      return Promise.resolve({});
    },
    "resources.unsubscribe": () => {
      calls.unsubscribe += 1;
      return Promise.resolve({});
    },
    events: {
      subscribe: () => {
        throw new Error("unused");
      },
      on: (_name: string, handler: (event: { data: unknown }) => void) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
    },
  } as unknown as SettingsRpc;
  return {
    rpc,
    calls,
    inputs,
    emit(sample) {
      for (const listener of listeners) listener({ data: sample });
    },
    answer(history, servers) {
      const last = history[history.length - 1];
      reply = last === undefined ? { history, servers } : { history, servers, sample: last };
    },
    failSubscribe() {
      failure = new Error("down");
    },
  };
}
