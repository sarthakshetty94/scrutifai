import addon from './index.ts'

// The open edition builds with the empty add-on (none.ts), which brings no sign-in of its own. The pages that only
// make sense on the user's own PC (agents set up from the app, Start a team) are shown then.
export const OPEN_EDITION = !addon.Gate
