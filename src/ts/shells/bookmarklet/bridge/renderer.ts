import { aliases, eventMethods, invokeChannels, kebabToCamel, sendMethods } from '../../../core/ipc/manifest';
import { invokeHandler } from '../../../core/ipc/invokeHandler';

import type { IpcHandler } from '../../../core/ipc/invokeHandler';
import type { WindowApi } from '../../../core/types/ipc';

type Channel =
    | (typeof invokeChannels)[number]
    | (typeof aliases)[keyof typeof aliases]
    | (typeof sendMethods)[keyof typeof sendMethods];
type EventChannel = (typeof eventMethods)[keyof typeof eventMethods];
type Listener = (payload: unknown) => void;

export const createBookmarkletBridge = (handlers: Partial<Record<Channel, IpcHandler>>) => {
    const registry = { ...handlers };
    const listeners = new Map<EventChannel, Set<Listener>>();
    const api: Record<string, (...args: never[]) => unknown> = {};
    let active = true;

    const invoke = async (channel: Channel, args: unknown[]) => {
        if (!active) throw new Error('Bridge is disposed');
        const handler = registry[channel];
        if (!handler) throw new Error(`Unsupported bridge channel: ${channel}`);
        return invokeHandler(channel, handler, null, args);
    };
    for (const channel of invokeChannels) api[kebabToCamel(channel)] = (...args: unknown[]) => invoke(channel, args);
    for (const [method, channel] of Object.entries(aliases))
        api[method] = (...args: unknown[]) => invoke(channel, args);
    for (const [method, channel] of Object.entries(sendMethods)) api[method] = () => invoke(channel, []);
    for (const [method, channel] of Object.entries(eventMethods)) {
        api[method] = (listener: Listener) => {
            if (!active) return () => undefined;
            const set = listeners.get(channel) ?? new Set<Listener>();
            listeners.set(channel, set);
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        };
    }
    return {
        api: api as WindowApi,
        emit: (channel: EventChannel, payload?: unknown) => {
            if (active) for (const listener of listeners.get(channel) ?? []) listener(payload);
        },
        dispose: () => {
            active = false;
            listeners.clear();
        },
    };
};
