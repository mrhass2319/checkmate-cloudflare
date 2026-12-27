export interface ILogger {
  child(bindings: Record<string, unknown>): ILogger;
  info(obj: unknown, message?: string): void;
  warn(obj: unknown, message?: string): void;
  error(obj: unknown, message?: string): void;
}
