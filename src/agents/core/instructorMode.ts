// Local Instructor Mode definition: the advice-only profile used when the agent
// must guide without executing (read-only phase, blocked write, or the user asks
// how). It replaces reliance on provider defaults.

export const INSTRUCTOR_MODE_PROFILE = "instructor";

export const INSTRUCTOR_MODE_GUIDELINE = [
  "### Instructor Mode",
  "- Profile `instructor`: read-only or asked how -> literal steps, commands, evidence; never claim a run; `UNTESTED`.",
].join("\n");

export const INSTRUCTOR_MODE_DEFINITION = INSTRUCTOR_MODE_GUIDELINE;
