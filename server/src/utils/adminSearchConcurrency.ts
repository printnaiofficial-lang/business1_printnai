const CAPACITY = 4;

export class AdminSearchConcurrencyLimiter {
    #activePermits = 0;

    get activePermits(): number {
        return this.#activePermits;
    }

    tryAcquire(weight: number): (() => void) | null {
        if (
            !Number.isSafeInteger(weight) ||
            weight <= 0 ||
            weight > CAPACITY
        ) {
            throw new RangeError(
                `weight must be a positive integer no greater than ${CAPACITY}`
            );
        }

        if (this.#activePermits + weight > CAPACITY) {
            return null;
        }

        this.#activePermits += weight;
        let released = false;

        return () => {
            if (released) {
                return;
            }

            released = true;
            this.#activePermits -= weight;
        };
    }
}
