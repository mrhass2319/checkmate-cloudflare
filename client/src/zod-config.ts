import { config } from "zod";

// Keep the strict CSP free of unsafe-eval; Zod's interpreter provides the same validation.
config({ jitless: true });
