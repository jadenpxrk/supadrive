import * as stylex from "@stylexjs/stylex";

/**
 * StyleX markers let a component observe an ancestor or sibling it owns,
 * replacing what would otherwise be a global descendant selector. They must be
 * declared in a `.stylex.*` module and bound to a named export so the compiler
 * can hash them.
 */

export const avatarGroup = stylex.defineMarker();

export const eventCalendarToday = stylex.defineMarker();
