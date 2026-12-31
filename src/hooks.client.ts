import { z } from "zod";

// Configure Zod before route schemas load. Its runtime code generation probe violates script-src.
z.config({ jitless: true });
