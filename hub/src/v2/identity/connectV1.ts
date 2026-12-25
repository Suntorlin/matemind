/** Hub glue: v2 creates employees through the v1 employee service, which reaches the files on their machine. */
import type { Machine } from '../../sync/machineCache'
import type { EmployeeService } from '../../sync/employeeService'
import type { V2Kernel } from '../kernel/ports'
import { connectStaffHost } from './staff'

export function connectStaffToV1(kernel: V2Kernel, engine: { getMachinesByNamespace(namespace: string): Machine[]; getEmployeeService(): EmployeeService }): void {
    const ns = kernel.namespace
    connectStaffHost(kernel, {
        machines: () => engine.getMachinesByNamespace(ns).map((m) => ({ id: m.id, name: m.metadata?.displayName || m.metadata?.host || '没有名字的机器', online: m.active, homeDir: m.metadata?.homeDir ?? null })),
        create: ({ soul, ...input }) => engine.getEmployeeService().create(ns, { ...input, agent: 'claude' }, soul),
        identity: (id) => engine.getEmployeeService().identity(ns, id),
    })
}
