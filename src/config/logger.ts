import chalk from "chalk";

const getTimestamp = () => {
  return new Date().toISOString();
};

export const logger = {
  info: (message: string, meta?: unknown) => {
    console.log(
      chalk.blue(`[INFO] [${getTimestamp()}] ${message}`),
      meta || ""
    );
  },

  warn: (message: string, meta?: unknown) => {
    console.warn(
      chalk.yellow(`[WARN] [${getTimestamp()}] ${message}`),
      meta || ""
    );
  },

  error: (message: string, meta?: unknown) => {
    console.error(
      chalk.red(`[ERROR] [${getTimestamp()}] ${message}`),
      meta || ""
    );
  },

  debug: (message: string, meta?: unknown) => {
    if (process.env.NODE_ENV === "development") {
      console.log(
        chalk.gray(`[DEBUG] [${getTimestamp()}] ${message}`),
        meta || ""
      );
    }
  },
};