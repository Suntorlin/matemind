import type { GeminiPermissionMode } from '@matemind/protocol/types';
import type { MessageRouteContext } from '@/api/types';

export type PermissionMode = GeminiPermissionMode;

export interface GeminiMode {
    permissionMode: PermissionMode;
    model?: string;
    /** The group route of a queued group message; the echo at dequeue carries it to the hub. */
    routeContext?: MessageRouteContext;
}
