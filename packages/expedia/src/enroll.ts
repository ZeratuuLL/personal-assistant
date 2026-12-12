import { DIALOG_WINDOW_MS, ExpediaAccessError, inProfile, type AccessOptions } from "./access.js";
import { askEmail, ExpediaPromptError } from "./prompt.js";

/**
 * Device-owner setup only: asks for the profile's contact email in a private
 * dialog and saves it, both inside one profile transaction. It never contacts
 * Expedia. Entering the already enrolled contact changes nothing; a different
 * contact replaces it, and the store drops the replaced contact's saved access.
 * Searches and the connection check never call this.
 */
export function enrollContact(profile: string, options: Pick<AccessOptions, "signal" | "testing">): Promise<void> {
  const ask = options.testing?.askEmail ?? askEmail;
  return inProfile(profile, options, async ({ tx, now, live }) => {
    live();
    let email: string;
    try {
      email = await ask({ profile, signal: tx.signal, deadlineMs: now() + DIALOG_WINDOW_MS });
    } catch (error) {
      if (error instanceof ExpediaPromptError && error.kind === "invalid-answer") throw new ExpediaAccessError("invalid-email");
      throw error;
    }
    live();
    await tx.enroll(email);
  });
}
