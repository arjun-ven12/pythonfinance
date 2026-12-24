const crypto = require("node:crypto");
// Unit tests are independent of a developer's backend URL and credentials.
process.env.BACKEND_URL = "http://localhost:3000";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
