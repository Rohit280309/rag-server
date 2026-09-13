import type { Request, Response } from "express";
import { signupService, loginService, refreshTokenService } from "./auth.service.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/apiResponse.js";

export const signup = asyncHandler(async (req: Request, res: Response) => {
  const result = await signupService(req.body);

  res.status(201).json(new ApiResponse(true, "User created successfully", result));
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const result = await loginService(req.body);

  res.status(200).json(new ApiResponse(true, "Login successful", result));
});

export const refreshToken = asyncHandler(async (req: Request, res: Response) => {
  const token = req.body.refreshToken;
  const result = await refreshTokenService(token);

  res.status(200).json(new ApiResponse(true, "Token refreshed successfully", result));
});

export const getMe = asyncHandler(async (req: Request, res: Response) => {
  const user = req.user;

  res.json(new ApiResponse(true, "User fetched successfully", {
    id: user?.id,
    email: user?.email,
    name: user?.name,
  }));
});