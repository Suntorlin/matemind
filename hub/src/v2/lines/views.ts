/** Row → contract view mappers for the lines context. */
import { PlacementSchema, type Delivery, type Line, type LineSpec } from '@matemind/protocol/v2'
import type { DeliveryRow, LineRow, SpecRow } from './store'

export function lineView(r: LineRow): Line {
    return {
        id: r.id as never,
        namespace: r.namespace,
        kind: r.kind,
        parentId: r.parent_id as never,
        rootId: r.root_id as never,
        upstream: r.upstream,
        status: r.status,
        statusVersion: r.status_version,
        expectedDelivery: r.expected_delivery,
        currentSessionId: r.current_session_id as never,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        closedAt: r.closed_at,
    }
}

function json<T>(s: string | null | undefined, fallback: T): T {
    try {
        return s ? (JSON.parse(s) as T) : fallback
    } catch {
        return fallback
    }
}

export function specView(s: SpecRow): LineSpec {
    return {
        lineId: s.line_id as never,
        employeeId: s.employee_id as never,
        assigneeLineId: s.assignee_line_id as never,
        linkedAskLineId: s.linked_ask_line_id as never,
        successorLineId: s.successor_line_id as never,
        title: s.title,
        brief: s.brief,
        goal: s.goal,
        acceptance: s.acceptance,
        lifetime: s.lifetime,
        placement: PlacementSchema.parse(json(s.placement, {})),
        coordinates: json(s.coordinates, {}),
        deadlineAt: s.deadline_at,
        timeoutNotifiedAt: s.timeout_notified_at,
        finalDeliveryId: s.final_delivery_id,
        groupId: s.group_id,
        legacyRef: s.legacy_ref,
    }
}

export function deliveryView(d: DeliveryRow): Delivery {
    return {
        id: d.id as never,
        namespace: d.namespace,
        commandId: d.command_id,
        lineId: d.line_id as never,
        toLineId: d.to_line_id as never,
        kind: d.kind as Delivery['kind'],
        status: d.status as Delivery['status'],
        verdict: d.verdict as Delivery['verdict'],
        text: d.text,
        reportId: d.report_id,
        links: json(d.links, []),
        memories: json(d.memories, []),
        fromSessionId: d.from_session_id as never,
        fromBindingVersion: d.from_binding_version,
        sourceRef: d.source_ref,
        queueId: d.queue_id,
        late: d.late === 1,
        acceptance: d.acceptance as Delivery['acceptance'],
        createdAt: d.created_at,
        decidedAt: d.decided_at,
    }
}
