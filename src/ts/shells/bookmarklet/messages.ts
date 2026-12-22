export type StandaloneStatus =
    | 'idle'
    | 'starting'
    | 'running'
    | 'stopping'
    | 'blocked'
    | 'uncertain'
    | 'unavailable'
    | 'pending-unavailable'
    | 'disposed';
export type PanelCommand = 'start' | 'stop' | 'reconcile' | 'edit-exposure' | 'edit-target' | 'close';
export type PanelMessage = { type: 'init'; status?: StandaloneStatus } | { type: 'status'; status: StandaloneStatus };

const statuses: readonly string[] = [
    'idle',
    'starting',
    'running',
    'stopping',
    'blocked',
    'uncertain',
    'unavailable',
    'pending-unavailable',
    'disposed',
];
const commands: readonly string[] = ['start', 'stop', 'reconcile', 'edit-exposure', 'edit-target', 'close'];
const startStatuses = new Set<StandaloneStatus>(['idle', 'blocked']);

export function canStart(status: StandaloneStatus): boolean {
    return startStatuses.has(status);
}

export function isCommand(value: unknown): value is { type: PanelCommand } {
    return (
        value !== null &&
        typeof value === 'object' &&
        Object.keys(value).length === 1 &&
        'type' in value &&
        typeof value.type === 'string' &&
        commands.includes(value.type)
    );
}

export function isDevMessage(
    value: unknown,
    capability: string,
): value is { type: PanelCommand | 'ready'; capability: string } {
    if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
    if (!('capability' in value) || value.capability !== capability || !('type' in value)) return false;
    return value.type === 'ready' || isCommand({ type: value.type });
}

export function isPanelMessage(value: unknown): value is PanelMessage {
    if (value === null || typeof value !== 'object' || !('type' in value)) return false;
    if (value.type === 'init' && Object.keys(value).length === 1) return true;
    return (
        (value.type === 'status' || value.type === 'init') &&
        Object.keys(value).length === 2 &&
        'status' in value &&
        typeof value.status === 'string' &&
        statuses.includes(value.status)
    );
}
