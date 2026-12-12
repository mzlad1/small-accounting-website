/**
 * Per-deployment feature switches.
 *
 * The same code serves more than one Firebase project, and not every
 * project wants every feature. Vite inlines `import.meta.env` at BUILD
 * time, so each deployment bakes in its own answers and the branches that
 * are off are stripped out as dead code — a build for one project cannot
 * show another project's features, and there is no runtime cost.
 *
 * This exists so there is ONE branch. Most of what ships is a fix both
 * projects need (a cascade delete, a double-submit guard, a mis-resolved
 * cheque link), and those often arrive in the same commit as a feature
 * only one project wants. Maintaining a per-project branch would mean
 * cherry-picking every shared fix by hand, forever, and the first one
 * missed is a bug left live in a real client's books.
 *
 * To switch a feature on for another project, extend its comparison
 * (`PROJECT_ID === "a" || PROJECT_ID === "b"`). Keep it a plain `===` on
 * the inlined string: that is what lets the bundler fold the value and
 * drop the branch. An `Array.includes` lookup reads the same but cannot
 * be folded, so the dead UI would ship to every project.
 */

const PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID;


export const FEATURES = {
  /**
   * Offer a currency on cheques, payments and order lines.
   *
   * When this is off the forms simply do not show a currency field and
   * everything is written as shekels, which is what those books already
   * hold. The totals need no switch of their own: a split across one
   * currency is a single figure, so they render exactly as before.
   *
   * Note this does NOT cover the personal-cheques page, which has offered
   * شيقل/دولار to every project since long before this flag existed.
   * Taking that away would be removing a feature someone already uses.
   */
  multiCurrency: PROJECT_ID === "howwebuildtest",

  /**
   * Offer "مشروع" as a kind of customer record, which renames that
   * record's two sides to المصاريف/الوارد. With this off, no record can
   * be marked as one, so every account reads as an ordinary عميل — which
   * is what they all are.
   */
  projectAccounts: PROJECT_ID === "howwebuildtest",
} as const;
