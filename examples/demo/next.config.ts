import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "sandprint"],
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
