/** Port → owning pid, resolved from the OS listener tables at subscribe time. */
export type Listeners = ReadonlyMap<number, number>;
