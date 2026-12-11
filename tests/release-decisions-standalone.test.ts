// The same release decisions on a standalone MongoDB (no replica set, so no
// transactions): rooms are decided one at a time under leases instead.
// Run with: npm test
import "./fixtures/standalone-mongo";
import "./release-decisions.test";
