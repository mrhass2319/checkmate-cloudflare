export const internalError = { status: 500, message: "Internal error" };
export class AppError extends Error {
  constructor(public definition: any, options: { message?: string; service?: string; details?: any } = {}) {
    super(options.message || definition?.message || "Internal error");
    this.name = "AppError";
    this.details = options.details;
    this.service = options.service;
  }
  details?: any;
  service?: string;
}
