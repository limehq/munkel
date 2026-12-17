import type { StateUpdate } from '../shared/types';
import { PUSH_CHANNELS } from '../shared/ipc-channels';

export type StatePushTarget = {
	isDestroyed?: () => boolean;
	send(channel: string, payload: unknown): void;
};

function canSend(target: StatePushTarget | null | undefined): target is StatePushTarget {
	return Boolean(target && !target.isDestroyed?.());
}

export function broadcastStateUpdate(
	update: StateUpdate,
	targets: {
		menu?: StatePushTarget | null;
		palette?: StatePushTarget | null;
		notch?: StatePushTarget | null;
	},
): void {
	if (canSend(targets.menu)) targets.menu.send(PUSH_CHANNELS.STATE_UPDATE, update);
	if (canSend(targets.palette)) targets.palette.send(PUSH_CHANNELS.STATE_UPDATE, update);
	if (canSend(targets.notch)) targets.notch.send(PUSH_CHANNELS.STATE_UPDATE, update);
}
