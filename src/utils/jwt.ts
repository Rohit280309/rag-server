import "dotenv/config";
import jwt from "jsonwebtoken";

export interface TokenPayload {
  userId: string;
  email: string;
}

const getAccessSecret = (): string => {
  const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error(
      "JWT access secret key is missing. Please define JWT_ACCESS_SECRET or JWT_SECRET in your .env file."
    );
  }
  return secret;
};

const getRefreshSecret = (): string => {
  const secret = process.env.JWT_REFRESH_SECRET;
  if (!secret) {
    throw new Error(
      "JWT refresh secret key is missing. Please define JWT_REFRESH_SECRET in your .env file."
    );
  }
  return secret;
};

export const generateAccessToken = (payload: TokenPayload): string => {
  const expiresIn = process.env.JWT_ACCESS_EXPIRES_IN || "15m";
  return jwt.sign(payload, getAccessSecret(), {
    expiresIn: expiresIn as any,
  });
};

export const generateRefreshToken = (payload: TokenPayload): string => {
  const expiresIn = process.env.JWT_REFRESH_EXPIRES_IN || "7d";
  return jwt.sign(payload, getRefreshSecret(), {
    expiresIn: expiresIn as any,
  });
};

export const verifyAccessToken = (token: string): TokenPayload => {
  return jwt.verify(token, getAccessSecret()) as TokenPayload;
};

export const verifyRefreshToken = (token: string): TokenPayload => {
  return jwt.verify(token, getRefreshSecret()) as TokenPayload;
};

// Aliases for backward compatibility
export const generateToken = generateAccessToken;
export const verifyToken = verifyAccessToken;