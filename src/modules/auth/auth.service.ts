import {
  findUserByEmail,
  findUserById,
  createUser,
  updateLastLogin,
} from "./auth.repository.js";
import { hashPassword, comparePassword } from "../../utils/password.js";
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
} from "../../utils/jwt.js";
import type {
  SignupInput,
  LoginInput,
  AuthResponse,
} from "./auth.types.js";
import { ApiError } from "../../utils/apiError.js";

export const signupService = async (
  input: SignupInput
): Promise<AuthResponse> => {
  const { email, password, name } = input;

  // 1. Check existing user
  const existingUser = await findUserByEmail(email);

  if (existingUser) {
    throw new ApiError(400, "User already exists");
  }

  // 2. Hash password
  const hashedPassword = await hashPassword(password);

  // 3. Create user
  const user = await createUser({
    email,
    password: hashedPassword,
    name: name!,
  });

  // 4. Generate tokens
  const tokenPayload = {
    userId: user.id,
    email: user.email,
  };
  const accessToken = generateAccessToken(tokenPayload);
  const refreshToken = generateRefreshToken(tokenPayload);

  // 5. Return response
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
    accessToken,
    refreshToken,
  };
};

export const loginService = async (
  input: LoginInput
): Promise<AuthResponse> => {
  const { email, password } = input;

  // 1. Find user
  const user = await findUserByEmail(email);

  if (!user) {
    throw new ApiError(400, "Invalid credentials");
  }

  // 2. Compare password
  const isMatch = await comparePassword(password, user.password);

  if (!isMatch) {
    throw new ApiError(400, "Invalid credentials");
  }

  // 3. Update last login
  await updateLastLogin(user.id);

  // 4. Generate tokens
  const tokenPayload = {
    userId: user.id,
    email: user.email,
  };
  const accessToken = generateAccessToken(tokenPayload);
  const refreshToken = generateRefreshToken(tokenPayload);

  // 5. Return response
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
    accessToken,
    refreshToken,
  };
};

export const refreshTokenService = async (
  refreshToken: string
): Promise<AuthResponse> => {
  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    throw new ApiError(401, "Invalid or expired refresh token");
  }

  const user = await findUserById(payload.userId);

  if (!user) {
    throw new ApiError(401, "User not found");
  }

  const tokenPayload = {
    userId: user.id,
    email: user.email,
  };

  const newAccessToken = generateAccessToken(tokenPayload);
  const newRefreshToken = generateRefreshToken(tokenPayload);

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  };
};