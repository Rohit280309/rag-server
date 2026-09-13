import prisma from "../../config/db.js";

export const findUserByEmail = async (email: string) => {
  return prisma.user.findUnique({
    where: { email },
  });
};

export const findUserById = async (id: string) => {
  return prisma.user.findUnique({
    where: { id },
  });
};

export const createUser = async (data: {
  email: string;
  password: string;
  name?: string | null;
}) => {
  return prisma.user.create({
    data,
  });
};

export const updateLastLogin = async (id: string) => {
  return prisma.user.update({
    where: { id },
    data: {
      lastLoginAt: new Date(),
    },
  });
};