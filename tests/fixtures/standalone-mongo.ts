// Imported before a suite that reads it: node:test starts a suite's hooks as
// soon as they are registered, so the flag must be set before that import runs.
process.env.RELEASE_DECISIONS_STANDALONE = "1";
