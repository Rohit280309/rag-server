import type { JwtPayload } from "../modules/auth/auth.types.js";
import type { User } from "@prisma/client";

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}