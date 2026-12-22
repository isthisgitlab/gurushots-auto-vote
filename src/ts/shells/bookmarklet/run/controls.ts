import type { RunStatus } from './controller';

export interface RuntimeController {
    status(): RunStatus;
    start(): Promise<void>;
    stop(): void;
    dispose(): Promise<void>;
    reconcile(): Promise<boolean>;
    subscribe(listener: (status: RunStatus) => void): () => void;
}

export function createStandaloneControls(controller: RuntimeController, limits: () => string) {
    return {
        status: controller.status,
        limits,
        subscribe: controller.subscribe,
        command(command: 'start' | 'stop' | 'reconcile'): void {
            if (command === 'start') controller.start().catch(() => controller.stop());
            else if (command === 'stop') controller.stop();
            else controller.reconcile().catch(() => false);
        },
        requestClose(): boolean {
            const status = controller.status();
            if (status === 'starting' || status === 'running' || status === 'stopping') {
                controller.stop();
                return false;
            }
            controller.dispose().catch(() => {});
            return true;
        },
    };
}
