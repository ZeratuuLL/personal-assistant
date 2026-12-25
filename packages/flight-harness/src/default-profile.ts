/** Which account a flight or hotel request reads with when it names none; one rule for both tools.
 * Expedia keeps its own (`soleProfile`, packages/expedia): it cannot be read without an account. */

/** The `--profile` value that asks for a visitor's prices. No profile name can hold an `@`. */
export const visitorValue = '@visitor';

/** The one saved profile. None saved: undefined, so the source is read as a visitor. Several: the
 * caller's refusal; the tool never picks one of a person's accounts for them. */
export function defaultProfile(saved: readonly string[], several: (names: readonly string[]) => Error): string | undefined {
  if (saved.length > 1) throw several(saved);
  return saved[0];
}
