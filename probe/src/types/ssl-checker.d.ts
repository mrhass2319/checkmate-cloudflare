declare module "ssl-checker" {
  import { Agent } from "https";
  export interface SSLDetails { daysRemaining: number; valid: boolean; validFrom: string; validTo: string; validFor: string[] }
  export interface SSLOptions { agent?: Agent; method?: string; port?: number; rejectUnauthorized?: boolean; validateSubjectAltName?: boolean; timeout?: number }
  function sslChecker(hostname: string, options?: SSLOptions): Promise<SSLDetails>;
  export = sslChecker;
}
