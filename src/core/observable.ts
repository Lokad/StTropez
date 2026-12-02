import { throwError, throwDisposed } from "./bounds.ts";
/** Queue work from the active listener for after the synchronous command and its notifications. */
export type AfterDelivery = (work: () => void) => void;
export type ObservableListener = (afterDelivery: AfterDelivery) => void;
export interface Observable<T> {
    /** Read the latest published state synchronously. */
    readonly getSnapshot: () => T;
    /** The listener can queue writes with afterDelivery, including when it unsubscribes itself. */
    readonly subscribe: (listener: ObservableListener) => () => void;
}
type Registration = { active: boolean };
type Deliveries = Map<ObservableListener, { scope: NotificationScope; registrations: Registration[] }>;
// Browsers and headless hosts both provide a console without importing platform types.
declare const console: { error: (error: unknown) => void };
const maxFollowUpsPerChain = 256;
type FollowUpChain = { scheduled: number; reported: boolean };

/** All stores publish before delivery. Each callback runs once per publication; reentrant writes are rejected. */
export class NotificationScope {
    readonly #delivery: {
        depth: number;
        batches: number;
        pending: Deliveries;
        following: (() => void)[];
        draining: boolean;
        activeChain: FollowUpChain | undefined;
    };
    #subscriptions = 0;
    readonly #onListenerError: (error: unknown) => void;
    constructor(onListenerError?: (error: unknown) => void, parent?: NotificationScope) {
        this.#onListenerError =
            onListenerError ?? (parent && parent.#onListenerError) ?? ((error) => console.error(error));
        this.#delivery = (parent && parent.#delivery) ?? {
            depth: 0,
            batches: 0,
            pending: new Map(),
            following: [],
            draining: false,
            activeChain: undefined
        };
    }
    assertWritable(): void {
        if (this.#delivery.depth)
            throwError("Reentrant mutation during a read-only callback. Queue the write with afterDelivery.");
    }
    /** @internal Report a host callback failure without interrupting delivery or paint. */
    report(error: unknown): void {
        try {
            this.#onListenerError(error);
        } catch {
            /* The reporter itself can fail. */
        }
    }
    /** @internal Run teardown after the current command if a read-only callback is active. */
    deferCleanup(work: () => void): boolean {
        if (!this.#delivery.depth) return false;
        this.afterCommand(work);
        return true;
    }
    /** @internal A cancel action can publish again, so it shares the follow-up loop limit. */
    deferCancel(work: () => void): boolean {
        if (!this.#delivery.depth) return false;
        NotificationScope.#queueFollowUp(this, work);
        return true;
    }
    read<T>(action: () => T): T {
        this.#delivery.depth++;
        try {
            return action();
        } finally {
            this.#delivery.depth--;
        }
    }
    subscriptionChanged(delta: number): void {
        this.#subscriptions += delta;
    }
    subscriptionCount(): number {
        return this.#subscriptions;
    }
    static #queueFollowUp(scope: NotificationScope, work: () => void): void {
        const state = scope.#delivery,
            chain = state.activeChain ?? { scheduled: 0, reported: false };
        if (chain.scheduled === maxFollowUpsPerChain) {
            if (!chain.reported) {
                chain.reported = true;
                scope.report(
                    new RangeError(`Notification follow-up chain exceeded ${maxFollowUpsPerChain} callbacks.`)
                );
            }
            return;
        }
        chain.scheduled++;
        scope.afterCommand(work, chain);
    }
    /** @internal Queue an ownership check after the command and its notifications. */
    afterCommand(work: () => void, chain?: FollowUpChain): void {
        const state = this.#delivery;
        state.following.push(() => {
            state.activeChain = chain;
            try {
                work();
            } catch (error) {
                this.report(error);
            }
        });
        if (state.draining) return;
        state.draining = true;
        // Also leave the initiating command time to finish its receipt and cleanup.
        void Promise.resolve().then(() => {
            try {
                for (const next of state.following) next();
            } finally {
                state.activeChain = undefined;
                state.following.length = 0;
                state.draining = false;
            }
        });
    }
    /** Defers shared-scope notifications until this synchronous action ends; committed writes are not rolled back. */
    batch<T>(action: () => T): T {
        this.assertWritable();
        this.#delivery.batches++;
        try {
            return action();
        } finally {
            if (--this.#delivery.batches === 0) {
                const pending = this.#delivery.pending;
                this.#delivery.pending = new Map();
                this.#notify(pending);
            }
        }
    }
    /** Single-store status publication may nest during delivery; commands own write guards. */
    publish<T>(store: Store<T>, value: T): void {
        const changed = new Set<Store<unknown>>();
        store.set(value, changed);
        this.deliver([...changed]);
    }
    deliver(stores: readonly Store<unknown>[]): void {
        // Capture all callbacks before delivery: subscription changes affect later publications.
        const listeners: Deliveries = this.#delivery.batches ? this.#delivery.pending : new Map();
        for (const store of stores) store.collect(listeners, this);
        if (!this.#delivery.batches) this.#notify(listeners);
    }
    #notify(listeners: Deliveries): void {
        this.#delivery.depth++;
        try {
            for (const [listener, { scope, registrations }] of listeners) {
                const active = () => registrations.some((registration) => registration.active);
                const enteredActive = active();
                let delivering = true,
                    retiredSelf = false;
                try {
                    listener((work) => {
                        if (!delivering) throwError("A follow-up must be requested by the active listener.");
                        NotificationScope.#queueFollowUp(scope, () => {
                            if (retiredSelf || active()) work();
                        });
                    });
                } catch (error) {
                    scope.report(error);
                } finally {
                    delivering = false;
                    retiredSelf = enteredActive && !active();
                }
            }
        } finally {
            this.#delivery.depth--;
        }
    }
}

/** Internal publication primitive, not a host reactive library. */
export class Store<T> {
    readonly #subscriptions = new Map<Registration, ObservableListener>();
    #changes?: Set<(listeners: Deliveries) => void>;
    #value: T;
    #closed?: string;
    readonly #scope: NotificationScope | undefined;
    readonly observable: Observable<T>;
    constructor(value: T, scope?: NotificationScope) {
        this.#value = value;
        this.#scope = scope;
        this.observable = Object.freeze({
            getSnapshot: () => this.#value,
            subscribe: (listener: ObservableListener) => {
                if (this.#closed) throwDisposed(this.#closed);
                // Registrations have independent lifetimes even when they share a callback.
                const subscription = { active: true };
                this.#subscriptions.set(subscription, listener);
                this.#scope?.subscriptionChanged(1);
                return () => {
                    subscription.active = false;
                    if (this.#subscriptions.delete(subscription)) this.#scope?.subscriptionChanged(-1);
                };
            }
        });
    }
    close(owner: string, finalDelivery: boolean | (() => void) = false): void {
        this.#closed = owner;
        try {
            if (typeof finalDelivery === "function") finalDelivery();
        } finally {
            this.#scope?.subscriptionChanged(-this.#subscriptions.size);
            if (finalDelivery !== true) {
                for (const registration of this.#subscriptions.keys()) registration.active = false;
            }
            this.#subscriptions.clear();
        }
    }
    get(): T {
        return this.#value;
    }
    set(value: T, changed: Set<Store<unknown>>): void {
        if (Object.is(value, this.#value)) return;
        this.#value = value;
        changed.add(this);
    }
    subscribeChanges(listener: (value: T, afterDelivery: AfterDelivery) => void): () => void {
        const scope = this.#scope;
        if (!scope) throwError("Change listeners require a notification scope.");
        const registrations = (this.#changes ??= new Set());
        const registration = { active: true };
        const capture = (listeners: Deliveries) => {
            const value = this.#value;
            listeners.set(
                (after) => {
                    if (registration.active) listener(value, after);
                },
                { scope, registrations: [registration] }
            );
        };
        registrations.add(capture);
        scope.subscriptionChanged(1);
        return () => {
            registration.active = false;
            if (registrations.delete(capture)) scope.subscriptionChanged(-1);
        };
    }
    collect(listeners: Deliveries, scope: NotificationScope): void {
        for (const [registration, listener] of this.#subscriptions) {
            const delivery = listeners.get(listener);
            if (!delivery) listeners.set(listener, { scope, registrations: [registration] });
            else if (!delivery.registrations.includes(registration)) delivery.registrations.push(registration);
        }
        // A batch can coalesce snapshot reads but each change keeps its own payload.
        if (this.#changes) for (const capture of this.#changes) capture(listeners);
    }
}
