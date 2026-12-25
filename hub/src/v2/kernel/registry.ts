/**
 * Generic registry (plugin pattern). Contexts register named strategies at boot:
 * executor adapters, monitor predicates, heal actions, memory lift rules, inbox renderers.
 * Adding behavior = register a new name; callers look up by name from config rows.
 */
export class Registry<T> {
    private readonly items = new Map<string, T>()
    constructor(readonly what: string) {}

    register(name: string, item: T): this {
        if (this.items.has(name)) throw new Error(`${this.what} already registered: ${name}`)
        this.items.set(name, item)
        return this
    }

    get(name: string): T {
        const item = this.items.get(name)
        if (item === undefined) throw new Error(`${this.what} not registered: ${name}`)
        return item
    }

    find(name: string): T | undefined {
        return this.items.get(name)
    }

    has(name: string): boolean {
        return this.items.has(name)
    }

    names(): string[] {
        return [...this.items.keys()]
    }
}
